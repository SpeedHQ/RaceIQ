import { expect, test } from "bun:test";
import { LIVE_ENGINEER_AUDIO_CATALOG_VERSION, type LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { LiveTtsAudioError, LiveTtsAudioPlayer, type LiveTtsAudioPort } from "../../ui/audio/live-tts-player";
import { LiveTtsPlaybackSession, type LiveTtsSynthesize } from "../../ui/audio/live-tts-session";
import { usesLiveVoice } from "../../ui/radio/live-tts-gate";

const line = { type: "live-engineer-voice-line", protocolVersion: 3, deliveryId: "delivery-1", decisionId: "decision-1", family: "race-engineer", mode: "automatic", priority: "high", sourceSequence: 1, sessionId: "session-1", timelineEpoch: 1, createdSessionTimeMs: 1000, expiresSessionTimeMs: 10000, catalogVersion: LIVE_ENGINEER_AUDIO_CATALOG_VERSION, segmentIds: ["engineer.box"], text: "Box this lap" } as LiveEngineerVoiceLineMessageV3;
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

function harness(options: { synthesize?: LiveTtsSynthesize; decode?: () => Promise<AudioBuffer>; play?: () => Promise<void>; now?: () => number } = {}) {
  const statuses: string[] = [];
  const calls = { synth: 0, plays: 0, fallbackStarts: 0, fallbackCancels: 0, stops: 0 };
  const audio: LiveTtsAudioPort = {
    decode: options.decode ?? (async () => ({ duration: 0.1 }) as AudioBuffer),
    play: options.play ?? (async () => { calls.plays += 1; }),
    stop: () => { calls.stops += 1; }, setVolume: () => {}, dispose: () => {},
  };
  const session = new LiveTtsPlaybackSession(
    audio,
    { enqueueControl: (message) => statuses.push(`${message.status}:${message.reason ?? ""}`), finishVoiceLine: () => {}, setPlayback: () => {} },
    options.synthesize ?? (async () => { calls.synth += 1; return new ArrayBuffer(4); }),
    { start: () => { calls.fallbackStarts += 1; }, cancel: () => { calls.fallbackCancels += 1; } },
    options.now ?? (() => 1000),
  );
  return { session, statuses, calls };
}

test("live success reports started then completed without touching the fallback", async () => {
  const { session, statuses, calls } = harness();
  session.start(line, true, 0.8, false, false);
  await flush();
  expect(statuses).toEqual(["started:", "completed:"]);
  expect(calls).toMatchObject({ synth: 1, plays: 1, fallbackStarts: 0 });
});

test("synthesis failure hands the line to the clip fallback when the pack is ready", async () => {
  const { session, statuses, calls } = harness({ synthesize: async () => { throw new Error("503"); } });
  session.start(line, true, 0.8, true, true);
  await flush();
  expect(calls).toMatchObject({ plays: 0, fallbackStarts: 1 });
  expect(statuses).toEqual([]);
});

test("synthesis failure without a pack fails with tts-unavailable", async () => {
  const { session, statuses, calls } = harness({ synthesize: async () => { throw new Error("503"); } });
  session.start(line, true, 0.8, false, false);
  await flush();
  expect(statuses).toEqual(["failed:tts-unavailable"]);
  expect(calls.fallbackStarts).toBe(0);
});

test("undecodable audio falls back or fails tts-unavailable", async () => {
  const decode = async () => { throw new LiveTtsAudioError("decode-failed", "bad"); };
  const withPack = harness({ decode });
  withPack.session.start(line, true, 0.8, false, true);
  await flush();
  expect(withPack.calls.fallbackStarts).toBe(1);
  const withoutPack = harness({ decode });
  withoutPack.session.start(line, true, 0.8, false, false);
  await flush();
  expect(withoutPack.statuses).toEqual(["failed:tts-unavailable"]);
});

test("line expiring during slow synthesis fails expired without audio", async () => {
  let clock = 1000;
  let release!: () => void;
  const { session, statuses, calls } = harness({ now: () => clock, synthesize: () => new Promise<ArrayBuffer>((resolve) => { release = () => resolve(new ArrayBuffer(4)); }) });
  session.start(line, true, 0.8, false, true);
  clock = line.expiresSessionTimeMs + 1;
  release();
  await flush();
  expect(statuses).toEqual(["failed:expired"]);
  expect(calls).toMatchObject({ plays: 0, fallbackStarts: 0 });
});

test("cancel aborts in-flight synthesis and reports nothing", async () => {
  let signal!: AbortSignal;
  const { session, statuses, calls } = harness({ synthesize: (_text, abort) => { signal = abort; return new Promise<ArrayBuffer>((_, reject) => abort.addEventListener("abort", () => reject(new Error("aborted")))); } });
  session.start(line, true, 0.8, false, true);
  session.cancel();
  await flush();
  expect(signal.aborted).toBe(true);
  expect(statuses).toEqual([]);
  expect(calls.fallbackStarts).toBe(0);
});

test("cancel after fallback hand-off cancels the clip session", async () => {
  const { session, calls } = harness({ synthesize: async () => { throw new Error("503"); } });
  session.start(line, true, 0.8, false, true);
  await flush();
  session.cancel();
  expect(calls.fallbackCancels).toBe(1);
});

test("radio disabled reports muted without synthesizing", async () => {
  const { session, statuses, calls } = harness();
  session.start(line, false, 0.8, false, true);
  await flush();
  expect(statuses).toEqual(["muted:radio-disabled"]);
  expect(calls.synth).toBe(0);
});

test("blocked audio after synthesis fails audio-blocked", async () => {
  const { session, statuses } = harness({ play: async () => { throw new LiveTtsAudioError("audio-blocked", "blocked"); } });
  session.start(line, true, 0.8, false, true);
  await flush();
  expect(statuses).toEqual(["started:", "failed:audio-blocked"]);
});

test("live voice gate: clips mode and spotter or text-less lines stay on clips", () => {
  expect(usesLiveVoice(line, "live-tts")).toBe(true);
  expect(usesLiveVoice({ ...line, family: "opponent-pace" }, "live-tts")).toBe(true);
  expect(usesLiveVoice(line, "clips")).toBe(false);
  expect(usesLiveVoice({ ...line, family: "spotter" }, "live-tts")).toBe(false);
  expect(usesLiveVoice({ ...line, text: undefined }, "live-tts")).toBe(false);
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
    decodeAudioData: async () => ({ duration: 0.1 }),
    createBufferSource: () => {
      const source = { ...node(), buffer: null, onended: () => {}, start: () => { queueMicrotask(() => source.onended()); }, stop: () => {} };
      sources.push(source);
      return source;
    },
  } as unknown as AudioContext;
  const player = new LiveTtsAudioPlayer(context);
  const buffer = await player.decode(new ArrayBuffer(8));
  await player.play(buffer, true);
  expect(sources).toHaveLength(3);
  (context as unknown as { decodeAudioData: () => Promise<never> }).decodeAudioData = async () => { throw new Error("bad"); };
  expect(await player.decode(new ArrayBuffer(8)).catch((error: { code?: string }) => error.code)).toBe("decode-failed");
});
