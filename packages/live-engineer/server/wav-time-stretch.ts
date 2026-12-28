interface WavLayout {
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  float: boolean;
  dataOffset: number;
  dataLength: number;
}

const FRAME_MS = 25;
const SEARCH_MS = 10;

function parseWav(view: DataView): WavLayout | null {
  if (view.byteLength < 12 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) return null;
  let fmt: Omit<WavLayout, "dataOffset" | "dataLength"> | null = null;
  let offset = 12;
  while (offset + 8 <= view.byteLength) {
    const id = view.getUint32(offset);
    const declared = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === 0x666d7420 && body + 16 <= view.byteLength) {
      let tag = view.getUint16(body, true);
      const bitsPerSample = view.getUint16(body + 14, true);
      if (tag === 0xfffe && declared >= 26 && body + 26 <= view.byteLength) tag = view.getUint16(body + 24, true);
      fmt = { channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), bitsPerSample, float: tag === 3 };
      if (tag !== 1 && tag !== 3) return null;
    } else if (id === 0x64617461) {
      if (!fmt) return null;
      const available = view.byteLength - body;
      const dataLength = declared > available ? available : declared;
      return { ...fmt, dataOffset: body, dataLength };
    }
    offset = body + declared + (declared & 1);
  }
  return null;
}

function supported(layout: WavLayout): boolean {
  if (layout.channels < 1 || layout.sampleRate < 1) return false;
  return layout.float ? layout.bitsPerSample === 32 : layout.bitsPerSample === 16;
}

function decode(view: DataView, layout: WavLayout): Float32Array[] {
  const bytes = layout.bitsPerSample / 8;
  const frames = Math.floor(layout.dataLength / (bytes * layout.channels));
  const channels = Array.from({ length: layout.channels }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < layout.channels; c++) {
      const at = layout.dataOffset + (i * layout.channels + c) * bytes;
      channels[c]![i] = layout.float ? view.getFloat32(at, true) : view.getInt16(at, true) / 32768;
    }
  }
  return channels;
}

function wsola(input: Float32Array[], sampleRate: number, tempo: number): Float32Array[] {
  const frames = input[0]!.length;
  const frameLength = Math.max(64, Math.round((sampleRate * FRAME_MS) / 1000) & ~1);
  const hop = frameLength / 2;
  const tolerance = Math.round((sampleRate * SEARCH_MS) / 1000);
  const analysisHop = hop * tempo;
  const outFrames = Math.max(1, Math.round(frames / tempo));
  if (frames < frameLength * 2) return input.map((channel) => channel.slice(0, outFrames));

  const mono = new Float32Array(frames);
  for (const channel of input) for (let i = 0; i < frames; i++) mono[i]! += channel[i]! / input.length;

  const window = new Float32Array(frameLength);
  for (let i = 0; i < frameLength; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / frameLength);

  const padded = outFrames + frameLength * 2;
  const output = input.map(() => new Float32Array(padded));
  const maxStart = frames - frameLength;
  let previous = 0;
  for (let k = 0, outPos = 0; outPos < outFrames; k++, outPos += hop) {
    let start: number;
    if (k === 0) start = 0;
    else {
      const nominal = Math.round(k * analysisHop);
      const natural = previous + hop;
      const lo = Math.max(0, nominal - tolerance);
      const hi = Math.min(maxStart, nominal + tolerance);
      if (lo > hi) break;
      start = Math.min(hi, Math.max(lo, nominal));
      if (natural + hop <= frames) {
        let best = -Infinity;
        for (let candidate = lo; candidate <= hi; candidate++) {
          let score = 0;
          for (let i = 0; i < hop; i++) score += mono[natural + i]! * mono[candidate + i]!;
          if (score > best) { best = score; start = candidate; }
        }
      }
    }
    for (let c = 0; c < input.length; c++) {
      const source = input[c]!;
      const target = output[c]!;
      for (let i = 0; i < frameLength; i++) target[outPos + i]! += source[start + i]! * window[i]!;
    }
    previous = start;
  }
  return output.map((channel) => channel.subarray(0, outFrames));
}

function encode(channels: Float32Array[], layout: WavLayout): ArrayBuffer {
  const frames = channels[0]!.length;
  const bytes = layout.bitsPerSample / 8;
  const dataLength = frames * layout.channels * bytes;
  const buffer = new ArrayBuffer(44 + dataLength);
  const view = new DataView(buffer);
  const blockAlign = layout.channels * bytes;
  view.setUint32(0, 0x52494646);
  view.setUint32(4, 36 + dataLength, true);
  view.setUint32(8, 0x57415645);
  view.setUint32(12, 0x666d7420);
  view.setUint32(16, 16, true);
  view.setUint16(20, layout.float ? 3 : 1, true);
  view.setUint16(22, layout.channels, true);
  view.setUint32(24, layout.sampleRate, true);
  view.setUint32(28, layout.sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, layout.bitsPerSample, true);
  view.setUint32(36, 0x64617461);
  view.setUint32(40, dataLength, true);
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < layout.channels; c++) {
      const at = 44 + (i * layout.channels + c) * bytes;
      const sample = channels[c]![i]!;
      if (layout.float) view.setFloat32(at, sample, true);
      else view.setInt16(at, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
    }
  }
  return buffer;
}

export function stretchWavTempo(wav: ArrayBuffer, tempo: number): ArrayBuffer {
  if (!(tempo > 0) || tempo === 1) return wav;
  const view = new DataView(wav);
  const layout = parseWav(view);
  if (!layout || !supported(layout)) return wav;
  const input = decode(view, layout);
  if (input[0]!.length === 0) return wav;
  return encode(wsola(input, layout.sampleRate, tempo), layout);
}
