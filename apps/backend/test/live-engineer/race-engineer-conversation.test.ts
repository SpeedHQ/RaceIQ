import { afterEach, expect, test } from "bun:test";
import { WebSocketManager, type WSData } from "@raceiq/backend-core/runtime/websocket-manager";
import { AiProviderError } from "@raceiq/assistant/ai/provider-error";
import { CALLOUT_LOCALES } from "@raceiq/live-engineer-core/callout-locales";
import type { EngineerBrief, EngineerConversationV1, EngineerGap, EngineerSpeechV1, EngineerToolResult } from "@raceiq/shared/racing/live/engineer-questions";
import { Effect } from "effect";
import type { EngineerAnswerEvent, EngineerAnswerRequest } from "../../src/runtime/race-engineer-answer";
import { RaceEngineerConversation, type SynthesizedSpeech } from "../../src/runtime/race-engineer-conversation";

const { checking, failures } = CALLOUT_LOCALES.en.engineerQuestion;

function gap(carId: string, name: string): EngineerGap {
  return {
    carId, name, position: 3, classPosition: 3, relation: "ahead", gapS: 1.4, bestLapDeltaS: null, catch: null,
    lastLapS: null, bestLapS: null, inPit: false, tyreCompound: null, tyreAgeLaps: null,
  };
}

function briefFor(sessionKey: string): EngineerBrief {
  const status = { sessionType: "race", position: 4, classPosition: 4, lap: 5, totalLaps: 20, lapsRemaining: 15, timeRemainingS: null, flags: [], inPit: false };
  return { sessionKey, status, ahead: gap("car-1", "Lando Norris"), behind: gap("car-2", "Carlos Sainz"), sections: [] };
}

function fakeClock() {
  let time = 0;
  const timers = new Set<{ at: number; fire: () => void }>();
  const settle = async () => { for (let turn = 0; turn < 8; turn++) await new Promise((resolve) => setImmediate(resolve)); };
  const delay = (ms: number) => Effect.callback<void>((resume) => {
    const timer = { at: time + ms, fire: () => resume(Effect.void) };
    timers.add(timer);
    return Effect.sync(() => { timers.delete(timer); });
  });
  return {
    now: () => time,
    delay,
    wait: (ms: number) => Effect.runPromise(delay(ms)),
    settle,
    async advance(ms: number) {
      const target = time + ms;
      await settle();
      while (true) {
        const next = [...timers].filter((timer) => timer.at <= target).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        time = next.at;
        timers.delete(next);
        next.fire();
        await settle();
      }
      time = target;
    },
  };
}

type Script = (request: EngineerAnswerRequest, clock: ReturnType<typeof fakeClock>) => AsyncIterable<EngineerAnswerEvent>;

const say = (...parts: string[]): Script => async function* () {
  for (const text of parts) yield { type: "text", text };
};

const open: RaceEngineerConversation[] = [];
afterEach(() => { for (const conversation of open.splice(0)) { conversation.cancel(); conversation.cancel(); } });

function setup(...scripts: Script[]) {
  const clock = fakeClock();
  const state = {
    connected: true,
    sessionKey: "session-1" as string | null,
    modelKey: "openai/fast",
    brief: async (): Promise<EngineerBrief | null> => state.sessionKey === null ? null : briefFor(state.sessionKey),
    query: async (): Promise<unknown> => ({ status: "unavailable", reason: "Not known." }),
    synthesize: async (text: string, _signal?: AbortSignal): Promise<SynthesizedSpeech> => ({ status: "audio", stream: new Blob([text]).stream() }),
  };
  const sent: EngineerSpeechV1[] = [];
  const published: EngineerConversationV1[] = [];
  const requests: EngineerAnswerRequest[] = [];
  const synthesized: string[] = [];
  const synthesize = (text: string, signal?: AbortSignal) => { synthesized.push(text); return state.synthesize(text, signal); };
  const conversation = new RaceEngineerConversation({
    port: { brief: () => state.brief(), query: (() => state.query()) as never },
    answer: (request) => {
      const script = scripts[Math.min(requests.length, scripts.length - 1)]!;
      requests.push(request);
      return script(request, clock);
    },
    modelKey: () => state.modelKey,
    liveGameId: () => "f1-2025",
    language: () => "en",
    synthesizeFixed: synthesize,
    synthesizeAnswer: synthesize,
    sink: { connected: () => state.connected, send: (message) => { sent.push(message); return state.connected; } },
    publish: (value) => published.push(value),
    now: clock.now,
    delay: clock.delay,
  });
  open.push(conversation);
  const plays = () => sent.filter((message) => message.action === "play");
  const status = (value: "started" | "finished" | "failed" | "muted", speechId = plays().at(-1)!.speechId) =>
    conversation.speechStatus({ type: "race-engineer-speech-status", speechId, status: value } as never);
  return {
    clock, state, sent, published, requests, synthesized, conversation, plays, status,
    last: () => published.at(-1)!,
    ask: async (text = "Gap ahead?") => { const id = conversation.ask(text, "f1-2025"); await clock.settle(); return id; },
    speaking: () => new Response(conversation.openSpeech(plays().at(-1)!.speechId)).text(),
    finish: async () => { status("finished"); await clock.settle(); },
    /** Plays everything that is left and returns the lines in order. */
    async drain() {
      const lines: string[] = [];
      for (let id = ""; plays().at(-1) && plays().at(-1)!.speechId !== id;) {
        id = plays().at(-1)!.speechId;
        lines.push(await new Response(conversation.openSpeech(id)).text());
        status("finished", id);
        await clock.settle();
      }
      return lines;
    },
  };
}

const slow = (ms: number, ...parts: string[]): Script => async function* (_request, clock) {
  await clock.wait(ms);
  for (const text of parts) yield { type: "text", text };
};

test("the acknowledgement plays before the model answers, and its wording rotates", async () => {
  const engineer = setup(slow(3_000, "Norris is 1.4 ahead. You are closing."));
  await engineer.ask();
  expect(await engineer.speaking()).toBe(checking[0]!);
  expect(engineer.last()).toMatchObject({ phase: "checking", question: "Gap ahead?", answer: "" });
  await engineer.finish();
  await engineer.clock.advance(3_000);
  expect(engineer.last()).toMatchObject({ phase: "answering", answer: "Norris is 1.4 ahead. You are closing." });
  expect(await engineer.drain()).toEqual(["Norris is 1.4 ahead.", "You are closing."]);
  expect(engineer.last()).toMatchObject({ phase: "idle", answer: "Norris is 1.4 ahead. You are closing.", error: null });
  await engineer.ask();
  expect(await engineer.speaking()).toBe(checking[1]!);
});

test("a callout during the acknowledgement stops it at once and it starts again", async () => {
  const engineer = setup(slow(3_000, "Done."));
  await engineer.ask();
  const { speechId } = engineer.plays()[0]!;
  engineer.conversation.setCalloutActive(true);
  expect(engineer.sent.at(-1)).toMatchObject({ action: "stop", speechId });
  engineer.conversation.setCalloutActive(false);
  await engineer.clock.settle();
  expect(engineer.plays()).toHaveLength(2);
  expect(await engineer.speaking()).toBe(checking[0]!);
  expect(engineer.conversation.openSpeech(speechId)).toBeNull();
});

test("an answer that arrives during the callout replaces the cut acknowledgement", async () => {
  const engineer = setup(slow(1_000, "One. Two."));
  await engineer.ask();
  engineer.conversation.setCalloutActive(true);
  await engineer.clock.advance(1_000);
  expect(engineer.plays()).toHaveLength(1);
  engineer.conversation.setCalloutActive(false);
  expect(await engineer.drain()).toEqual(["One.", "Two."]);
});

test("a callout during a sentence restarts that sentence, not the answer", async () => {
  const engineer = setup(say("One. Two. "));
  await engineer.ask();
  await engineer.finish();
  expect(await engineer.speaking()).toBe("One.");
  engineer.status("started");
  engineer.conversation.setCalloutActive(true);
  engineer.conversation.setCalloutActive(false);
  expect(await engineer.drain()).toEqual(["One.", "Two."]);
});

test("a callout between sentences holds the next one", async () => {
  const engineer = setup(say("One. Two. "));
  const second = Promise.withResolvers<SynthesizedSpeech>();
  const { synthesize } = engineer.state;
  engineer.state.synthesize = (text) => text === "Two." ? second.promise : synthesize(text);
  await engineer.ask();
  await engineer.finish();
  await engineer.finish();
  const count = engineer.sent.length;
  engineer.conversation.setCalloutActive(true);
  second.resolve({ status: "audio", stream: new Blob(["Two."]).stream() });
  await engineer.clock.advance(1_000);
  expect(engineer.sent).toHaveLength(count);
  engineer.conversation.setCalloutActive(false);
  expect(await engineer.drain()).toEqual(["Two."]);
});

test("overlapping callouts hold the answer until the last one is over", async () => {
  const engineer = setup(say("One. Two. "));
  const manager = new WebSocketManager();
  manager.subscribeCalloutActive((active) => engineer.conversation.setCalloutActive(active));
  const radio = { data: { createdAt: 0, devTelemetrySubscribed: false, radioSink: true } satisfies WSData, send() {}, close() {} };
  manager.addClient(radio as never);
  const report = (deliveryId: string, status: string) =>
    manager.handleMessage(radio as never, JSON.stringify({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId, status }));
  await engineer.ask();
  await engineer.finish();
  const count = engineer.plays().length;
  for (const deliveryId of ["a", "b"]) manager.broadcastNotification({ type: "live-engineer-voice-line", deliveryId });
  report("a", "completed");
  await engineer.clock.settle();
  expect(engineer.plays()).toHaveLength(count);
  expect(engineer.sent.filter((message) => message.action === "stop")).toHaveLength(1);
  report("b", "completed");
  expect(await engineer.drain()).toEqual(["One.", "Two."]);
  manager.removeClient(radio as never);
});

test("sentences held longer than their lifetime are not spoken", async () => {
  const engineer = setup(say("One. Two. "));
  await engineer.ask();
  engineer.conversation.setCalloutActive(true);
  await engineer.clock.advance(20_001);
  const count = engineer.plays().length;
  engineer.conversation.setCalloutActive(false);
  await engineer.clock.settle();
  expect(engineer.plays()).toHaveLength(count);
  expect(engineer.last()).toMatchObject({ phase: "idle", answer: "One. Two." });
});

test("a new question replaces the pending one and ignores its late output and statuses", async () => {
  const late: Script = async function* (_request, clock) {
    await clock.wait(1_000);
    yield { type: "text", text: "Old answer. " };
  };
  const engineer = setup(late, slow(2_000, "New answer."));
  const first = await engineer.ask("First?");
  const old = engineer.plays()[0]!.speechId;
  const second = await engineer.ask("Second?");
  expect(second).not.toBe(first);
  expect(engineer.requests[0]!.signal.aborted).toBe(true);
  expect(engineer.sent).toContainEqual({ type: "race-engineer-speech", action: "stop", speechId: old });
  engineer.status("finished", old);
  engineer.status("failed", old);
  await engineer.clock.advance(2_000);
  expect(await engineer.drain()).toEqual([checking[1]!, "New answer."]);
  expect(engineer.last()).toMatchObject({ questionId: second, question: "Second?", answer: "New answer.", phase: "idle" });
});

test("a session change ends the question and clears the memory", async () => {
  const engineer = setup(say("Norris is ahead."), slow(5_000, "Never."), say("Fresh."));
  await engineer.ask();
  await engineer.drain();
  await engineer.ask("Second?");
  engineer.state.sessionKey = "session-2";
  await engineer.clock.advance(1_000);
  expect(engineer.last()).toMatchObject({ phase: "failed", error: "session-changed", answer: "" });
  expect(await engineer.drain()).toContain(failures["session-changed"]);
  await engineer.ask("Third?");
  expect(engineer.requests.at(-1)).toMatchObject({ exchanges: [], lastDiscussedCarId: null });
});

test("a question without a live session fails and says so", async () => {
  const engineer = setup(say("Never."));
  engineer.state.sessionKey = null;
  await engineer.ask();
  expect(engineer.last()).toMatchObject({ phase: "failed", error: "no-live-session" });
  expect(await engineer.drain()).toContain(failures["no-live-session"]);
  expect(engineer.requests).toHaveLength(0);
});

test("a live worker that stops replying ends the question", async () => {
  const engineer = setup(say("Never."));
  engineer.state.brief = () => new Promise(() => {});
  await engineer.ask();
  await engineer.clock.advance(2_000);
  expect(engineer.last()).toMatchObject({ phase: "failed", error: "no-live-session" });
});

const query = (tool: "get_pace" | "get_lap_trace", results: EngineerToolResult<unknown>[]): Script => async function* ({ port }) {
  yield { type: "tool", name: tool };
  results.push(await port.query(tool, {} as never, { lastDiscussedCarId: null }));
  yield { type: "text", text: "I could not read that lap." };
};

test("a slow lap file only makes that tool unavailable, while a lost worker ends the question", async () => {
  const results: EngineerToolResult<unknown>[] = [];
  const engineer = setup(query("get_lap_trace", results), query("get_pace", results));
  engineer.state.query = () => new Promise(() => {});
  await engineer.ask();
  await engineer.clock.advance(3_000);
  expect(results).toMatchObject([{ status: "unavailable" }]);
  expect(engineer.last()).toMatchObject({ error: null, answer: "I could not read that lap." });
  await engineer.ask();
  await engineer.clock.advance(2_000);
  expect(engineer.last()).toMatchObject({ phase: "failed", error: "no-live-session" });
});

const failWith = (error: Error): Script => () => ({ [Symbol.asyncIterator]: () => ({ next: () => Promise.reject(error) }) });
const providerError = (code: "missing-api-key" | "upstream", isRetryable = false) => new AiProviderError("failed", { code, isRetryable });

test("provider failures have their own message, and a missing provider is told apart", async () => {
  for (const [script, code] of [
    [failWith(providerError("missing-api-key")), "missing-provider"],
    [failWith(new Error("boom")), "provider-failed"],
    [say(""), "provider-failed"],
  ] as const) {
    const engineer = setup(script);
    await engineer.ask();
    expect(engineer.last()).toMatchObject({ phase: "failed", error: code });
    expect(engineer.requests).toHaveLength(1);
    expect(await engineer.drain()).toContain(failures[code]);
    engineer.conversation.setCalloutActive(true);
    engineer.conversation.setCalloutActive(false);
    expect(engineer.last().error).toBe(code);
  }
});

test("a temporary provider failure is retried only in the first seconds", async () => {
  const flaky = failWith(providerError("upstream", true));
  const engineer = setup(flaky, say("Recovered."));
  await engineer.ask();
  await engineer.clock.advance(500);
  expect(engineer.last()).toMatchObject({ phase: "answering", answer: "Recovered." });

  const tooLate = setup((_request, clock) => ({
    [Symbol.asyncIterator]: () => ({
      next: async () => {
        await clock.wait(4_600);
        throw providerError("upstream", true);
      },
    }),
  }));
  await tooLate.ask();
  await tooLate.clock.advance(4_600);
  expect(tooLate.last()).toMatchObject({ phase: "failed", error: "provider-failed" });
  expect(tooLate.requests).toHaveLength(1);
});

test("a model that takes too long ends in a timeout, but speaking a finished answer does not", async () => {
  const engineer = setup(slow(60_000, "Never."));
  await engineer.ask();
  await engineer.clock.advance(15_000);
  expect(engineer.last()).toMatchObject({ phase: "failed", error: "timeout" });
  expect(engineer.requests[0]!.signal.aborted).toBe(true);
  expect(await engineer.drain()).toContain(failures.timeout);

  const spoken = setup(say("One. Two."));
  await spoken.ask();
  await spoken.clock.advance(16_000);
  expect(spoken.last()).toMatchObject({ phase: "answering", error: null });
});

test("a sentence the model withdrew does not start again after a callout", async () => {
  const engineer = setup(async function* (_request, clock) {
    yield { type: "text", text: "The gap is two seconds. " };
    await clock.wait(1_000);
    yield { type: "tool", name: "get_gaps" };
    await clock.wait(1_000);
    yield { type: "text", text: "The gap is nine seconds. " };
  });
  await engineer.ask();
  await engineer.finish();
  expect(await engineer.speaking()).toBe("The gap is two seconds.");
  await engineer.clock.advance(1_000);
  engineer.conversation.setCalloutActive(true);
  engineer.conversation.setCalloutActive(false);
  await engineer.clock.advance(1_000);
  expect(await engineer.drain()).toEqual(["The gap is nine seconds."]);
});

test("cancelling while a sentence is being made stops everything about it", async () => {
  const engineer = setup(say("One. Two. "));
  let aborted = false;
  engineer.state.synthesize = async (text, signal) => {
    if (text !== "One.") return { status: "audio", stream: new Blob([text]).stream() };
    signal?.addEventListener("abort", () => { aborted = true; });
    return new Promise(() => {});
  };
  await engineer.ask();
  expect(engineer.synthesized).toContain("One.");
  engineer.conversation.cancel();
  await engineer.clock.settle();
  expect(aborted).toBe(true);
  expect(engineer.last()).toMatchObject({ phase: "failed", error: "cancelled" });
  expect(await engineer.drain()).toContain(failures.cancelled);
  engineer.conversation.cancel();
  expect(engineer.last()).toMatchObject({ questionId: null, phase: "idle", question: null, error: null });
});

test("answers stop at three sentences or 400 characters whatever the provider sends", async () => {
  const endless: Script = async function* () {
    for (let index = 1; index <= 50; index++) yield { type: "text", text: `Sentence ${index}. ` };
  };
  const sentences = setup(endless);
  await sentences.ask();
  expect(sentences.last().answer).toBe("Sentence 1. Sentence 2. Sentence 3.");
  expect(sentences.requests[0]!.signal.aborted).toBe(true);

  const long = setup(say("Short one. ", "word ".repeat(200)));
  await long.ask();
  expect(long.last().answer).toBe("Short one.");

  const unbroken = setup(say("word ".repeat(200)));
  await unbroken.ask();
  expect(unbroken.last()).toMatchObject({ phase: "failed", error: "provider-failed" });
});

test("decimals and initials do not end a sentence", async () => {
  const engineer = setup(say("M. Verstappen is 1", ".4 seconds ahead. ", "Push now"));
  await engineer.ask();
  await engineer.finish();
  expect(await engineer.drain()).toEqual(["M. Verstappen is 1.4 seconds ahead.", "Push now"]);
});

test("a muted radio, a missing radio and a missing voice leave the answer as text", async () => {
  const muted = setup(slow(1_000, "One. Two."));
  await muted.ask();
  muted.status("muted");
  await muted.clock.advance(1_000);
  expect(muted.plays()).toHaveLength(1);
  expect(muted.last()).toMatchObject({ phase: "idle", answer: "One. Two." });

  const absent = setup(say("One. Two."));
  absent.state.connected = false;
  await absent.ask();
  expect(absent.synthesized).toEqual([]);
  expect(absent.last()).toMatchObject({ phase: "idle", answer: "One. Two." });

  const voiceless = setup(slow(1_000, "One. Two."));
  voiceless.state.synthesize = async () => ({ status: "unavailable" });
  await voiceless.ask();
  await voiceless.clock.advance(1_000);
  expect(voiceless.plays()).toEqual([]);
  expect(voiceless.last()).toMatchObject({ phase: "idle", answer: "One. Two." });
});

test("closing the radio during an answer stops speech and keeps the text", async () => {
  const engineer = setup(say("One. Two. "));
  await engineer.ask();
  await engineer.finish();
  const count = engineer.plays().length;
  engineer.conversation.sinkLost();
  engineer.conversation.setCalloutActive(false);
  await engineer.clock.settle();
  expect(engineer.plays()).toHaveLength(count);
  expect(engineer.last()).toMatchObject({ phase: "idle", answer: "One. Two." });
});

test("synthesis taken over by a callout is tried again", async () => {
  const engineer = setup(say("One."));
  let attempts = 0;
  const { synthesize } = engineer.state;
  engineer.state.synthesize = (text) => text === "One." && ++attempts === 1 ? Promise.resolve({ status: "busy" }) : synthesize(text);
  await engineer.ask();
  await engineer.finish();
  await engineer.clock.advance(500);
  expect(await engineer.drain()).toEqual(["One."]);
});

test("follow-ups know the last four exchanges and the car last discussed", async () => {
  const engineer = setup(say("Norris is ahead."), failWith(new Error("Sainz")), say("Yes."));
  await engineer.ask("Question 1");
  await engineer.ask("Question 2");
  await engineer.ask("Question 3");
  expect(engineer.requests.at(-1)).toMatchObject({
    exchanges: [{ question: "Question 1", answer: "Norris is ahead." }],
    lastDiscussedCarId: "car-1",
  });
  for (const text of ["Question 4", "Question 5", "Question 6", "Question 7"]) await engineer.ask(text);
  expect(engineer.requests.at(-1)!.exchanges.map(({ question }) => question)).toEqual(["Question 3", "Question 4", "Question 5", "Question 6"]);
});

test("three slow answers flag the model until another one is chosen", async () => {
  const engineer = setup(slow(6_500, "Done."));
  for (let count = 1; count <= 3; count++) {
    await engineer.ask();
    await engineer.clock.advance(6_500);
    expect(engineer.last().modelSlow).toBe(count === 3);
  }
  engineer.state.modelKey = "openai/faster";
  engineer.conversation.settingsChanged();
  expect(engineer.last().modelSlow).toBe(false);
});

test("push to talk hears one word and repeats of what was just said", async () => {
  const engineer = setup(say("Fuel is fine."));
  engineer.conversation.hear({ text: " ", startedAgoMs: 500, mode: "push-to-talk" });
  expect(engineer.published).toEqual([]);
  engineer.conversation.hear({ text: "Fuel?", startedAgoMs: 500, mode: "push-to-talk" });
  await engineer.clock.settle();
  await engineer.finish();
  engineer.conversation.hear({ text: "fuel is fine", startedAgoMs: 500, mode: "push-to-talk" });
  await engineer.clock.settle();
  expect(engineer.requests.map(({ text }) => text)).toEqual(["Fuel?", "fuel is fine"]);
});

test("hands-free ignores stray words, the engineer and callouts, but hears the driver", async () => {
  const engineer = setup(say("Norris is one point four seconds ahead."));
  engineer.conversation.hear({ text: "yeah", startedAgoMs: 500, mode: "auto" });
  expect(engineer.published).toEqual([]);

  engineer.conversation.setCalloutActive(true);
  engineer.conversation.calloutSpoken("Car on your left, hold your line.");
  engineer.conversation.hear({ text: "car on your left hold your line", startedAgoMs: 1_000, mode: "auto" });
  engineer.conversation.setCalloutActive(false);
  expect(engineer.published).toEqual([]);

  engineer.conversation.hear({ text: "what is the gap ahead", startedAgoMs: 1_000, mode: "auto" });
  await engineer.clock.settle();
  await engineer.finish();
  expect(engineer.last().question).toBe("what is the gap ahead");
  engineer.conversation.hear({ text: "Norris is one point four seconds ahead", startedAgoMs: 1_000, mode: "auto" });
  await engineer.clock.settle();
  expect(engineer.requests).toHaveLength(1);

  await engineer.drain();
  await engineer.clock.advance(60_000);
  engineer.conversation.hear({ text: "Norris is one point four seconds ahead", startedAgoMs: 1_000, mode: "auto" });
  await engineer.clock.settle();
  expect(engineer.requests).toHaveLength(2);
});
