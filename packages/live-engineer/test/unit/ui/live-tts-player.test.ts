import { expect, test } from "bun:test";
import { LiveTtsAudioPlayer } from "../../../ui/audio/live-tts-player";

const SAMPLE_RATE = 1000;

function fakeContext(starts: number[][]) {
  const node = () => ({
    gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} },
    frequency: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {}, connect() {},
  });
  const source = () => {
    const created = {
      onended: null as (() => void) | null, connect() {}, stop() {},
      start(...args: number[]) { starts.push(args); queueMicrotask(() => created.onended?.()); },
    };
    return created;
  };
  return {
    state: "running", currentTime: 10, sampleRate: SAMPLE_RATE, outputLatency: 0.3, destination: {},
    createGain: node, createBiquadFilter: node, createDynamicsCompressor: node, createWaveShaper: node, createBufferSource: source,
    createBuffer: (_channels: number, length: number) => ({ getChannelData: () => new Float32Array(length) }),
  } as unknown as AudioContext;
}

const audio = (samples: Float32Array): AudioBuffer => ({ sampleRate: SAMPLE_RATE, duration: samples.length / SAMPLE_RATE, getChannelData: () => samples }) as unknown as AudioBuffer;

test("a line starts at once and drops the silence around the speech, whatever the headset latency", async () => {
  const starts: number[][] = [];
  const samples = new Float32Array(1500).fill(0.001);
  samples.fill(0.5, 200, 1000);
  await new LiveTtsAudioPlayer(fakeContext(starts)).play(audio(samples), { keyup: false, release: false });
  const [at, offset, duration] = starts[0]!;
  expect(at! - 10).toBeLessThanOrEqual(0.03);
  expect(offset).toBeCloseTo(0.17, 3);
  expect(duration).toBeCloseTo(0.91, 3);
});

test("a silent line still completes", async () => {
  const starts: number[][] = [];
  await new LiveTtsAudioPlayer(fakeContext(starts)).play(audio(new Float32Array(500)), { keyup: true, release: true });
  expect(starts[0]!.slice(1)).toEqual([0, 0.5]);
});
