export interface SpeechClip {
  /** Mono samples at the clip's own sample rate. */
  samples: Float32Array;
  sampleRate: number;
}

export class WavDecodeError extends Error {}

const RIFF = 0x52494646;
const WAVE = 0x57415645;
const FMT = 0x666d7420;
const DATA = 0x64617461;
const FORMAT_PCM = 1;
const FORMAT_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;
const MIN_SAMPLE_RATE = 3_000;
const MAX_SAMPLE_RATE = 768_000;
const HEADER_BYTES = 44;

interface WavFormat {
  float: boolean;
  channels: number;
  sampleRate: number;
}

function readFormatTag(view: DataView, body: number, declaredBytes: number): number {
  const tag = view.getUint16(body, true);
  const hasSubFormat = tag === FORMAT_EXTENSIBLE && declaredBytes >= 26 && body + 26 <= view.byteLength;
  return hasSubFormat ? view.getUint16(body + 24, true) : tag;
}

function readFormat(view: DataView, body: number, declaredBytes: number): WavFormat {
  if (body + 16 > view.byteLength) throw new WavDecodeError("WAV format chunk is truncated");
  const tag = readFormatTag(view, body, declaredBytes);
  const channels = view.getUint16(body + 2, true);
  const sampleRate = view.getUint32(body + 4, true);
  const bits = view.getUint16(body + 14, true);
  const float = tag === FORMAT_FLOAT && bits === 32;
  if (!float && !(tag === FORMAT_PCM && bits === 16)) throw new WavDecodeError(`Unsupported WAV encoding ${tag}/${bits}`);
  if (channels < 1 || sampleRate < MIN_SAMPLE_RATE || sampleRate > MAX_SAMPLE_RATE) {
    throw new WavDecodeError(`Unsupported WAV layout ${channels}x${sampleRate}`);
  }
  return { float, channels, sampleRate };
}

function readSamples(view: DataView, body: number, bytes: number, format: WavFormat): Float32Array {
  const { channels, float } = format;
  const sampleBytes = float ? 4 : 2;
  const samples = new Float32Array(Math.floor(bytes / (sampleBytes * channels)));
  const scale = (float ? 1 : 1 / 32768) / channels;
  let at = body;
  for (let frame = 0; frame < samples.length; frame += 1) {
    let sum = 0;
    for (let channel = 0; channel < channels; channel += 1) {
      sum += float ? view.getFloat32(at, true) : view.getInt16(at, true);
      at += sampleBytes;
    }
    samples[frame] = sum * scale;
  }
  return samples;
}

function readClip(view: DataView, body: number, declaredBytes: number, format: WavFormat): SpeechClip {
  const available = view.byteLength - body;
  // A streamed WAV is written before its length is known and may declare 0 or the maximum.
  const samples = readSamples(view, body, declaredBytes === 0 ? available : Math.min(declaredBytes, available), format);
  if (samples.length === 0) throw new WavDecodeError("WAV has no audio");
  return { samples, sampleRate: format.sampleRate };
}

/** Decodes 16-bit PCM or 32-bit float WAV to mono. */
export function decodeWav(wav: ArrayBuffer): SpeechClip {
  const view = new DataView(wav);
  if (view.byteLength < 12 || view.getUint32(0) !== RIFF || view.getUint32(8) !== WAVE) throw new WavDecodeError("Not a WAV file");
  let format: WavFormat | null = null;
  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const id = view.getUint32(offset);
    const declared = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === FMT) format = readFormat(view, body, declared);
    if (id === DATA) {
      if (!format) throw new WavDecodeError("WAV data precedes its format");
      return readClip(view, body, declared, format);
    }
    offset = body + declared + (declared & 1);
  }
  throw new WavDecodeError("WAV has no data chunk");
}

export function encodePcm16Wav(packets: readonly Uint8Array[], sampleRate: number, channels: number): ArrayBuffer {
  const dataBytes = packets.reduce((total, packet) => total + packet.byteLength, 0);
  const wav = new ArrayBuffer(HEADER_BYTES + dataBytes);
  const view = new DataView(wav);
  const frameBytes = channels * 2;
  view.setUint32(0, RIFF);
  view.setUint32(4, HEADER_BYTES - 8 + dataBytes, true);
  view.setUint32(8, WAVE);
  view.setUint32(12, FMT);
  view.setUint32(16, 16, true);
  view.setUint16(20, FORMAT_PCM, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * frameBytes, true);
  view.setUint16(32, frameBytes, true);
  view.setUint16(34, 16, true);
  view.setUint32(36, DATA);
  view.setUint32(40, dataBytes, true);
  const bytes = new Uint8Array(wav);
  let offset = HEADER_BYTES;
  for (const packet of packets) {
    bytes.set(packet, offset);
    offset += packet.byteLength;
  }
  return wav;
}

const SHORTEST_CLIP_S = 0.1;

export function skipStart({ samples, sampleRate }: SpeechClip, ms: number): SpeechClip {
  const last = Math.max(0, samples.length - sampleRate * SHORTEST_CLIP_S);
  return { samples: samples.subarray(Math.floor(Math.min(last, ms * sampleRate / 1000))), sampleRate };
}
