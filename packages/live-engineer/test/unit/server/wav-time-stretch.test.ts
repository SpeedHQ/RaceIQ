import { expect, test } from "bun:test";
import { stretchWavTempo } from "../../../server/wav-time-stretch";

function sineWav(frequency: number, seconds: number, sampleRate: number, float: boolean, channels = 1): ArrayBuffer {
  const frames = Math.round(seconds * sampleRate);
  const bytes = float ? 4 : 2;
  const buffer = new ArrayBuffer(44 + frames * channels * bytes);
  const view = new DataView(buffer);
  const tag = (offset: number, text: string) => { for (let i = 0; i < 4; i++) view.setUint8(offset + i, text.charCodeAt(i)); };
  tag(0, "RIFF"); view.setUint32(4, 36 + frames * channels * bytes, true); tag(8, "WAVE"); tag(12, "fmt ");
  view.setUint32(16, 16, true); view.setUint16(20, float ? 3 : 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * channels * bytes, true);
  view.setUint16(32, channels * bytes, true); view.setUint16(34, bytes * 8, true); tag(36, "data");
  view.setUint32(40, frames * channels * bytes, true);
  for (let i = 0; i < frames; i++) {
    const sample = 0.5 * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
    for (let c = 0; c < channels; c++) {
      const at = 44 + (i * channels + c) * bytes;
      if (float) view.setFloat32(at, sample, true); else view.setInt16(at, Math.round(sample * 32767), true);
    }
  }
  return buffer;
}

function inspect(wav: ArrayBuffer) {
  const view = new DataView(wav);
  const channels = view.getUint16(22, true);
  const bytes = view.getUint16(34, true) / 8;
  const float = view.getUint16(20, true) === 3;
  const dataLength = view.getUint32(40, true);
  const frames = dataLength / (channels * bytes);
  let crossings = 0;
  let last = 0;
  for (let i = 0; i < frames; i++) {
    const at = 44 + i * channels * bytes;
    const sample = float ? view.getFloat32(at, true) : view.getInt16(at, true);
    if (last < 0 && sample >= 0) crossings++;
    last = sample;
  }
  return { sampleRate: view.getUint32(24, true), channels, bits: bytes * 8, frames, riffSize: view.getUint32(4, true), byteLength: wav.byteLength, dataLength, crossings };
}

for (const [label, float, channels] of [["int16 mono", false, 1], ["float32 stereo", true, 2]] as const) {
  test(`${label}: 1.15x tempo shortens duration and keeps pitch`, () => {
    const rate = 24_000;
    const input = sineWav(220, 2, rate, float, channels);
    const out = stretchWavTempo(input, 1.15);
    const a = inspect(input);
    const b = inspect(out);
    expect(b.sampleRate).toBe(rate);
    expect(b.channels).toBe(channels);
    expect(b.bits).toBe(a.bits);
    expect(b.riffSize).toBe(b.byteLength - 8);
    expect(b.dataLength).toBe(b.byteLength - 44);
    expect(Math.abs(b.frames / (a.frames / 1.15) - 1)).toBeLessThan(0.03);
    const hzIn = a.crossings / (a.frames / rate);
    const hzOut = b.crossings / (b.frames / rate);
    expect(Math.abs(hzOut / hzIn - 1)).toBeLessThan(0.03);
  });
}

test("tempo 1 returns the input unchanged", () => {
  const input = sineWav(220, 0.2, 24_000, false);
  expect(stretchWavTempo(input, 1)).toBe(input);
});
