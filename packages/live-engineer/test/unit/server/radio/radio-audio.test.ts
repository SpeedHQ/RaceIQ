import { expect, test } from "bun:test";
import { RADIO_AUDIO_SAMPLE_RATE } from "@raceiq/live-engineer-core/contracts/radio-audio-contracts";
import { renderRadioWav } from "../../../../server/radio";
import { Resampler } from "../../../../server/radio/resampler";
import { makeWav, peak, silence, tone } from "../../../support/radio/harness";

const HEADER_BYTES = 44;

function render(wav: ArrayBuffer, radioStatic = false): Int16Array {
  return new Int16Array(renderRadioWav(wav, { radioStatic }), HEADER_BYTES).filter((_, index) => index % 2 === 0);
}

test("a rendered line is 48 kHz stereo 16-bit WAV", () => {
  const wav = renderRadioWav(makeWav(tone(100)), { radioStatic: false });
  const view = new DataView(wav);
  expect([view.getUint16(20, true), view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true)]).toEqual([1, 2, 48_000, 16]);
  expect(view.getUint32(40, true)).toBe(wav.byteLength - HEADER_BYTES);
});

test("the silence around speech is dropped, leaving short margins", () => {
  const samples = new Float32Array(36_000).fill(0.001);
  samples.set(tone(800), 4_800);
  const seconds = render(makeWav(samples)).length / RADIO_AUDIO_SAMPLE_RATE;
  expect(seconds).toBeGreaterThanOrEqual(0.9);
  expect(seconds).toBeLessThanOrEqual(0.96);
});

test("the effect delay does not cut off the end of the speech", () => {
  const output = render(makeWav(tone(100)));
  expect(peak(output.subarray(4_850, 5_000))).toBeGreaterThan(1000);
  expect(peak(output.subarray(-20))).toBeLessThan(30);
});

test("static opens and closes a silent line", () => {
  const output = render(silence(500), true);
  expect(peak(output.subarray(0, 4_320))).toBeGreaterThan(500);
  expect(peak(output.subarray(9_600, 28_000))).toBeLessThan(30);
  expect(peak(output.subarray(28_320))).toBeGreaterThan(500);
  expect(peak(render(silence(500)))).toBe(0);
});

test("every supported encoding sounds the same", () => {
  const samples = tone(100);
  const expected = render(makeWav(samples));
  for (const options of [{ float: true }, { channels: 2 }, { float: true, channels: 2 }]) {
    const actual = render(makeWav(samples, options));
    expect(actual).toHaveLength(expected.length);
    expect(peak(actual.map((sample, index) => sample - expected[index]!))).toBeLessThan(20);
  }
});

test("a streamed WAV with a wrong length plays the audio it has", () => {
  const samples = tone(100);
  const expected = render(makeWav(samples));
  for (const declaredDataBytes of [0, 0xffffffff, 1_000_000]) expect(render(makeWav(samples, { declaredDataBytes }))).toEqual(expected);
});

test("resampling reproduces the tone without images at any input rate", () => {
  for (const inputRate of [16_000, 22_050, 24_000, 44_100, 48_000, 96_000]) {
    const resampler = new Resampler(tone(100, inputRate, 5_000, 1), inputRate, RADIO_AUDIO_SAMPLE_RATE);
    let error = 0;
    for (let frame = 1_000; frame < 3_800; frame += 1) {
      const expected = Math.sin((2 * Math.PI * 5_000 * frame) / RADIO_AUDIO_SAMPLE_RATE);
      error = Math.max(error, Math.abs(resampler.sampleAt(frame * resampler.step) - expected));
    }
    expect(error).toBeLessThan(0.002);
  }
});
