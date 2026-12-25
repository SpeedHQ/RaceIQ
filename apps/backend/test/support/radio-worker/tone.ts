const SAMPLE_RATE = 24_000;

/** Mono speech stand-in: a tone, or silence at amplitude 0. */
export function toneWav(durationMs: number, amplitude = 12_000): ArrayBuffer {
  const samples = (SAMPLE_RATE * durationMs) / 1000;
  const wav = new ArrayBuffer(44 + samples * 2);
  const view = new DataView(wav);
  const ascii = (offset: number, text: string) => [...text].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let sample = 0; sample < samples; sample++) view.setInt16(44 + sample * 2, amplitude * Math.sin((2 * Math.PI * 440 * sample) / SAMPLE_RATE), true);
  return wav;
}

/** Root mean square of each stereo channel of a packet. */
export function channelLevels(packet: Uint8Array): { left: number; right: number } {
  const samples = new Int16Array(packet.buffer, packet.byteOffset, packet.byteLength / 2);
  const energy = [0, 0];
  samples.forEach((sample, index) => { energy[index % 2] += sample * sample; });
  const [left, right] = energy.map((sum) => Math.sqrt(sum / (samples.length / 2)));
  return { left, right };
}
