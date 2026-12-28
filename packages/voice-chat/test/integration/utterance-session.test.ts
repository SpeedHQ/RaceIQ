import { describe, expect, test } from "bun:test";
import { VOICE_CHAT_MAX_UTTERANCE_MS, type VoiceChatServerMessage } from "@raceiq/shared/platform/voice-chat/protocol";
import { hotwords, modelAlphabet } from "../../server/key-terms";
import type { VoiceDetector } from "../../server/speech-engine";
import { createUtteranceSession } from "../../server/utterance-session";

const SECOND = 16_000 * 2;
/** Loud samples are speech; the segment ends after `quietWindows` quiet windows, all but the last a pause. */
function detector(quietWindows = 1): VoiceDetector {
  let speaking = false;
  let quiet = 0;
  return {
    accept(window) {
      const loud = window.some((sample) => sample !== 0);
      quiet = loud ? 0 : quiet + 1;
      const ended = speaking && quiet >= quietWindows;
      speaking = loud || (speaking && !ended);
      return { speaking, paused: !loud, ended };
    },
    reset() { speaking = false; quiet = 0; },
  };
}

const speech = (seconds: number) => new Uint8Array(seconds * SECOND).fill(64);
const silence = (seconds: number) => new Uint8Array(seconds * SECOND);

function harness(mode: "auto" | "push-to-talk", decode: (samples: Float32Array) => Promise<string> = async (samples) => (samples.some(Boolean) ? "words" : "")) {
  const messages: VoiceChatServerMessage[] = [];
  const session = createUtteranceSession({ mode, detector: detector(), decode, emit: (message) => messages.push(message) });
  return { session, messages };
}

describe("decoding at a pause", () => {
  const PAUSE_WINDOWS = 16;
  const quarter = silence(0.256);
  function pausing(decode: (samples: Float32Array) => Promise<string>) {
    const messages: VoiceChatServerMessage[] = [];
    const session = createUtteranceSession({ mode: "auto", detector: detector(PAUSE_WINDOWS), decode, emit: (message) => messages.push(message) });
    return { session, finals: () => messages.filter((m) => m.type === "final") };
  }

  test("text decoded at the pause is the final when no speech follows", async () => {
    let decodes = 0;
    const { session, finals } = pausing(async () => `decode ${++decodes}`);
    session.audio(speech(0.256));
    session.audio(quarter);
    await session.settled();
    expect(decodes).toBe(1);
    expect(finals()).toEqual([]);
    session.audio(quarter);
    await session.settled();
    expect(decodes).toBe(1);
    expect(finals()).toEqual([{ type: "final", utterance: 1, text: "decode 1" }]);
  });

  test("speech after the pause is part of the final", async () => {
    const decoded: number[] = [];
    const { session, finals } = pausing(async (samples) => {
      decoded.push(samples.length);
      return String(samples.length);
    });
    session.audio(speech(0.256));
    session.audio(quarter);
    await session.settled();
    session.audio(speech(0.256));
    session.audio(quarter);
    session.audio(quarter);
    await session.settled();
    expect(finals()).toHaveLength(1);
    expect(Number(finals()[0].text)).toBeGreaterThanOrEqual(3 * 4096);
    expect(decoded.at(-1)).toBe(Number(finals()[0].text));
  });

  test("quiet speech that detection misses during the pause is part of the final", async () => {
    const messages: VoiceChatServerMessage[] = [];
    const loudOnly = detector(PAUSE_WINDOWS);
    const session = createUtteranceSession({
      mode: "auto",
      detector: { reset: () => loudOnly.reset(), accept: (window) => loudOnly.accept(window.map((sample) => (Math.abs(sample) > 0.1 ? sample : 0))) },
      decode: async (samples) => String(samples.filter((sample) => sample !== 0).length),
      emit: (message) => messages.push(message),
    });
    const quietSpeech = new Uint8Array(0.128 * SECOND).fill(2);
    session.audio(speech(0.256));
    session.audio(silence(0.128));
    session.audio(quietSpeech);
    session.audio(silence(0.256));
    await session.settled();
    expect(messages.filter((m) => m.type === "final")).toEqual([{ type: "final", utterance: 1, text: String(4096 + 2048) }]);
  });

  test("a failed decode at the pause is retried for the final", async () => {
    let decodes = 0;
    const { session, finals } = pausing(async () => {
      if (++decodes === 1) throw new Error("decode failed");
      return "words";
    });
    session.audio(speech(0.256));
    session.audio(quarter);
    await session.settled();
    session.audio(quarter);
    await session.settled();
    expect(finals()).toEqual([{ type: "final", utterance: 1, text: "words" }]);
  });

  test("the sixty second cap during a pause sends one final", async () => {
    const { session, finals } = pausing(async (samples) => String(samples.length));
    session.audio(speech(59.904));
    session.audio(silence(0.128));
    await session.settled();
    expect(finals()).toHaveLength(1);
  });
});

describe("utterance session", () => {
  test("silence sends nothing", async () => {
    const { session, messages } = harness("auto");
    session.audio(silence(3));
    await session.settled();
    expect(messages).toEqual([]);
  });

  test("speech followed by silence is one numbered utterance per turn", async () => {
    const { session, messages } = harness("auto");
    for (let turn = 0; turn < 2; turn++) {
      session.audio(speech(1));
      session.audio(silence(1));
    }
    await session.settled();
    expect(messages.filter((m) => m.type !== "partial")).toEqual([
      { type: "speech-start", utterance: 1 },
      { type: "speech-start", utterance: 2 },
      { type: "final", utterance: 1, text: "words" },
      { type: "final", utterance: 2, text: "words" },
    ]);
  });

  test("push-to-talk finalizes on end, not on a pause", async () => {
    const { session, messages } = harness("push-to-talk");
    session.audio(speech(1));
    session.audio(silence(2));
    await session.settled();
    expect(messages.some((m) => m.type === "final")).toBe(false);
    session.end();
    await session.settled();
    expect(messages.filter((m) => m.type === "final")).toEqual([{ type: "final", utterance: 1, text: "words" }]);
  });

  test("releasing push-to-talk without speaking sends one empty final", async () => {
    const { session, messages } = harness("push-to-talk");
    session.audio(silence(1));
    session.end();
    await session.settled();
    expect(messages).toEqual([{ type: "final", utterance: 1, text: "" }]);
  });

  test("an utterance is finalized at sixty seconds without end", async () => {
    let decoded = 0;
    const { session, messages } = harness("push-to-talk", async (samples) => { decoded = samples.length; return "long"; });
    session.audio(speech(61));
    await session.settled();
    expect(messages.filter((m) => m.type === "final")).toEqual([{ type: "final", utterance: 1, text: "long" }]);
    expect(decoded).toBeLessThanOrEqual(60 * 16_000 + 512);
  });

  test("partials are skipped while a decode runs and the final is still sent", async () => {
    const gate = Promise.withResolvers<string>();
    let calls = 0;
    const { session, messages } = harness("auto", () => (++calls === 1 ? gate.promise : Promise.resolve("done")));
    for (let i = 0; i < 6; i++) session.audio(speech(1));
    session.audio(silence(1));
    gate.resolve("stale partial");
    await session.settled();
    expect(calls).toBe(2);
    expect(messages.slice(1)).toEqual([{ type: "final", utterance: 1, text: "done" }]);
  });
});

test("a slow partial delays the next one by twice its decode time", async () => {
  let clock = 0;
  const decodedSeconds: number[] = [];
  const session = createUtteranceSession({
    mode: "auto",
    detector: detector(),
    now: () => clock,
    emit: () => {},
    async decode(samples) {
      decodedSeconds.push(Math.round((samples.length / 16_000) * 10) / 10);
      clock += 1000;
      return "words";
    },
  });
  for (let chunk = 0; chunk < 50; chunk++) {
    session.audio(speech(1).subarray(0, SECOND / 10));
    await session.settled();
  }
  expect(decodedSeconds.length).toBeGreaterThan(1);
  for (let i = 1; i < decodedSeconds.length; i++) expect(decodedSeconds[i] - decodedSeconds[i - 1]).toBeGreaterThanOrEqual(2);
});

test("audio too short to decode finalizes empty, in order, without reaching the engine", async () => {
  const decoded: number[] = [];
  const { session, messages } = harness("push-to-talk", async (samples) => {
    decoded.push(samples.length);
    await Bun.sleep(5);
    return "words";
  });
  session.end();
  session.audio(new Uint8Array(3));
  session.end();
  session.audio(speech(1));
  session.end();
  session.end();
  await session.settled();
  expect(decoded).toEqual([16_000]);
  expect(messages.filter((m) => m.type === "final").map((m) => m.text)).toEqual(["", "", "words", ""]);
});

test("end right after the utterance cap decodes nothing more", async () => {
  const decoded: number[] = [];
  const { session, messages } = harness("push-to-talk", async (samples) => {
    decoded.push(samples.length);
    return "words";
  });
  session.audio(speech(61).subarray(0, (VOICE_CHAT_MAX_UTTERANCE_MS / 1000) * SECOND));
  session.end();
  await session.settled();
  expect(decoded.filter((length) => length < 1600)).toEqual([]);
  expect(messages.filter((m) => m.type === "final").map((m) => m.text)).toEqual(["words", ""]);
});

test("key terms the model cannot spell are dropped instead of disabling every term", () => {
  const alphabet = modelAlphabet("▁t 0\nE 1\na 2\nu 3\n▁R 4\no 5\ng 6\ne 7");
  expect(hotwords(["Eau  Rouge", "Spa/Ea", "90"], alphabet)).toBe("Eau Rouge");
  expect(hotwords(["90"], alphabet)).toBeUndefined();
});
