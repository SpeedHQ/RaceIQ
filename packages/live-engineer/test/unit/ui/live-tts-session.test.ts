import { expect, test } from "bun:test";
import type { LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { LiveTtsAudioError, LiveTtsAudioPlayer, type LiveTtsAudioPort } from "../../../ui/audio/live-tts-player";
import { LiveTtsPlaybackSession, type LiveTtsSynthesize } from "../../../ui/audio/live-tts-session";

const line = { type: "live-engineer-voice-line", protocolVersion: 3, deliveryId: "delivery-1", decisionId: "decision-1", family: "race-engineer", mode: "automatic", priority: "high", sourceSequence: 1, sessionId: "session-1", timelineEpoch: 1, createdSessionTimeMs: 1000, expiresSessionTimeMs: 10000, segmentIds: ["engineer.box"], text: "Box this lap" } as LiveEngineerVoiceLineMessageV3;
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function harness(options: { synthesize?: LiveTtsSynthesize; decode?: () => Promise<AudioBuffer>; play?: () => Promise<void>; now?: () => number } = {}) {
  const statuses: string[] = [];
  const calls = { synth: 0, plays: 0, stops: 0, volumes: [] as number[] };
  const audio: LiveTtsAudioPort = {
    decode: options.decode ?? (async () => ({ duration: 0.1 }) as AudioBuffer),
    play: options.play ?? (async () => { calls.plays += 1; }),
    cancelRelease: () => {}, stop: () => { calls.stops += 1; }, setVolume: (value) => { calls.volumes.push(value); }, dispose: () => {},
  };
  const session = new LiveTtsPlaybackSession(
    audio,
    { enqueueControl: (message) => statuses.push(`${message.status}:${message.reason ?? ""}`), finishVoiceLine: () => {}, setPlayback: () => {} },
    options.synthesize ?? (async () => { calls.synth += 1; return new ArrayBuffer(4); }),
    options.now ?? (() => 1000),
  );
  return { session, statuses, calls };
}

test("success reports started then completed", async () => {
  const { session, statuses, calls } = harness();
  session.start(line, true, 0.8, false);
  await flush();
  expect(statuses).toEqual(["started:", "completed:"]);
  expect(calls).toMatchObject({ synth: 1, plays: 1 });
});

test("synthesis failure fails tts-unavailable", async () => {
  const { session, statuses, calls } = harness({ synthesize: async () => { throw new Error("503"); } });
  session.start(line, true, 0.8, false);
  await flush();
  expect(statuses).toEqual(["failed:tts-unavailable"]);
  expect(calls.plays).toBe(0);
});

test("undecodable audio fails decode-failed", async () => {
  const { session, statuses } = harness({ decode: async () => { throw new LiveTtsAudioError("decode-failed", "bad"); } });
  session.start(line, true, 0.8, false);
  await flush();
  expect(statuses).toEqual(["failed:decode-failed"]);
});

test("every family synthesizes its line text", async () => {
  for (const family of ["race-engineer", "opponent-pace", "spotter"] as const) {
    const texts: string[] = [];
    const { session, statuses } = harness({ synthesize: async (text) => { texts.push(text); return new ArrayBuffer(4); } });
    session.start({ ...line, family, text: `${family} text` }, true, 0.8, false);
    await flush();
    expect(texts).toEqual([`${family} text`]);
    expect(statuses).toEqual(["started:", "completed:"]);
  }
});

test("line expiring during slow synthesis fails expired without audio", async () => {
  let clock = 1000;
  let release!: () => void;
  const { session, statuses, calls } = harness({ now: () => clock, synthesize: () => new Promise<ArrayBuffer>((resolve) => { release = () => resolve(new ArrayBuffer(4)); }) });
  session.start(line, true, 0.8, false);
  clock = line.expiresSessionTimeMs + 1;
  release();
  await flush();
  expect(statuses).toEqual(["failed:expired"]);
  expect(calls.plays).toBe(0);
});

test("cancel aborts in-flight synthesis and reports nothing", async () => {
  let signal!: AbortSignal;
  const { session, statuses, calls } = harness({ synthesize: (_text, abort) => { signal = abort; return new Promise<ArrayBuffer>((_, reject) => abort.addEventListener("abort", () => reject(new Error("aborted")))); } });
  session.start(line, true, 0.8, false);
  session.cancel();
  await flush();
  expect(signal.aborted).toBe(true);
  expect(statuses).toEqual([]);
});

test("test line synthesizes the given text at the requested volume and yields to a live callout", async () => {
  const texts: string[] = [];
  const { session, calls } = harness({ synthesize: async (text) => { texts.push(text); return new ArrayBuffer(4); } });
  session.playTestLine("Radio check.", 0.4);
  await flush();
  expect(texts).toEqual(["Radio check."]);
  expect(calls).toMatchObject({ plays: 1, volumes: [0.4] });
  session.start(line, true, 0.8, false);
  session.playTestLine("Radio check.", 0.2);
  await flush();
  expect(texts).toEqual(["Radio check.", "Box this lap"]);
});

test("radio disabled reports muted without synthesizing", async () => {
  const { session, statuses, calls } = harness();
  session.start(line, false, 0.8, false);
  await flush();
  expect(statuses).toEqual(["muted:radio-disabled"]);
  expect(calls.synth).toBe(0);
});

test("blocked audio after synthesis fails audio-blocked", async () => {
  const { session, statuses } = harness({ play: async () => { throw new LiveTtsAudioError("audio-blocked", "blocked"); } });
  session.start(line, true, 0.8, false);
  await flush();
  expect(statuses).toEqual(["started:", "failed:audio-blocked"]);
});

test("live player decodes and plays through the radio chain with keyup and release static", async () => {
  const sources: unknown[] = [];
  const node = () => ({ connect: () => {} });
  const context = {
    createGain: () => ({ ...node(), gain: { value: 0, setValueAtTime: () => {}, linearRampToValueAtTime: () => {} } }),
    createBuffer: (_c: number, length: number, rate: number) => ({ duration: length / rate, getChannelData: () => new Float32Array(length) }),
    createBiquadFilter: () => ({ ...node(), type: "", frequency: { value: 0 } }),
    createDynamicsCompressor: () => ({ ...node(), threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 } }),
    createWaveShaper: () => ({ ...node(), curve: null, oversample: "none" }),
    destination: {}, state: "running", currentTime: 0, sampleRate: 48000,
    decodeAudioData: async () => ({ duration: 0.1, sampleRate: 1000, getChannelData: () => new Float32Array(100).fill(0.5) }),
    createBufferSource: () => {
      const source = { ...node(), buffer: null, onended: () => {}, start: () => { queueMicrotask(() => source.onended()); }, stop: () => {} };
      sources.push(source);
      return source;
    },
  } as unknown as AudioContext;
  const player = new LiveTtsAudioPlayer(context);
  const buffer = await player.decode(new ArrayBuffer(8));
  await player.play(buffer, { keyup: true, release: true });
  expect(sources).toHaveLength(3);
  sources.length = 0;
  await player.play(buffer, { keyup: false, release: true });
  expect(sources).toHaveLength(2);
  sources.length = 0;
  await player.play(buffer, { keyup: false, release: false });
  expect(sources).toHaveLength(1);
  (context as unknown as { decodeAudioData: () => Promise<never> }).decodeAudioData = async () => { throw new Error("bad"); };
  expect(await player.decode(new ArrayBuffer(8)).catch((error: { code?: string }) => error.code)).toBe("decode-failed");
});
