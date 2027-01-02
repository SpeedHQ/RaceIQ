import { afterEach, expect, test } from "bun:test";
import { AiProviderError } from "@raceiq/assistant/ai/provider-error";
import { CALLOUT_LOCALES } from "@raceiq/live-engineer-core/callout-locales";
import type { EngineerBrief, EngineerConversationV1, EngineerGap, EngineerToolResult } from "@raceiq/shared/racing/live/engineer-questions";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { Effect } from "effect";
import type { EngineerAnswerEvent, EngineerAnswerRequest } from "../../../src/runtime/race-engineer-answer";
import { RaceEngineerConversation, type SynthesizedSpeech } from "../../../src/runtime/race-engineer-conversation";
import { WAKE_CHIME } from "../../../src/runtime/wake-chime";

const CHIME = "(chime)";

const wavOf = (text: string): ArrayBuffer => new TextEncoder().encode(text).buffer as ArrayBuffer;

const { checking, failures } = CALLOUT_LOCALES.en.engineerQuestion;

function gap(carId: string, name: string): EngineerGap {
  return {
    carId, name, number: null, onTrackGapS: null, incidents: null, trackCuts: null, position: 3, classPosition: 3, relation: "ahead", gapS: 1.4, bestLapDeltaS: null, fasterBestLap: null, catch: null,
    lastLapS: null, bestLapS: null, inPit: false, tyreCompound: null, tyreAgeLaps: null, virtualEnergyPct: null,
  };
}

function briefFor(sessionKey: string): EngineerBrief {
  const status = { sessionType: "race", position: 4, classPosition: 4, lap: 5, totalLaps: 20, lapsRemaining: 15, timeRemainingS: null, flags: [], inPit: false };
  return { sessionKey, lapNumberOffset: 0, status, pace: null, ahead: gap("car-1", "Lando Norris"), behind: gap("car-2", "Carlos Sainz"), sections: [] };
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

async function* sentFirst(events: AsyncIterable<EngineerAnswerEvent>): AsyncGenerator<EngineerAnswerEvent> {
  yield { type: "sent" };
  yield* events;
}

const open: RaceEngineerConversation[] = [];
afterEach(() => { for (const conversation of open.splice(0)) { conversation.cancel(); conversation.cancel(); } });

function setup(...scripts: Script[]) {
  const clock = fakeClock();
  const state = {
    connected: true,
    sends: true,
    sessionKey: "session-1" as string | null,
    modelKey: "openai/fast",
    language: "en" as LiveEngineerCalloutLanguage,
    wakePhrase: false,
    brief: async (): Promise<EngineerBrief | null> => state.sessionKey === null ? null : briefFor(state.sessionKey),
    query: async (): Promise<unknown> => ({ status: "unavailable", reason: "Not known." }),
    synthesize: async (text: string, _signal?: AbortSignal): Promise<SynthesizedSpeech> => ({ status: "audio", wav: wavOf(text) }),
  };
  const sent: ({ action: "play"; id: string; line: string } | { action: "stop"; id: string })[] = [];
  const published: EngineerConversationV1[] = [];
  const requests: EngineerAnswerRequest[] = [];
  const synthesized: string[] = [];
  const order: string[] = [];
  const record: string[] = [];
  const startsMs: number[] = [];
  const synthesize = (text: string, signal?: AbortSignal) => { synthesized.push(text); return state.synthesize(text, signal); };
  const conversation = new RaceEngineerConversation({
    port: { brief: () => { order.push("brief"); return state.brief(); }, query: (() => state.query()) as never },
    record: { add: (type, text) => { record.push(`${type}: ${text}`); }, read: async () => [...record] },
    questionAsked: () => { order.push("asked"); },
    answer: (request) => {
      const script = scripts[Math.min(requests.length, scripts.length - 1)]!;
      requests.push(request);
      return state.sends ? sentFirst(script(request, clock)) : script(request, clock);
    },
    modelKey: () => state.modelKey,
    liveGameId: () => "f1-2025",
    language: () => state.language,
    needsWakePhrase: () => state.wakePhrase,
    synthesizeFixed: synthesize,
    synthesizeAnswer: synthesize,
    radio: {
      listening: () => state.connected,
      play: (id, wav, fromMs) => { startsMs.push(fromMs); sent.push({ action: "play", id, line: wav === WAKE_CHIME ? CHIME : new TextDecoder().decode(wav) }); },
      stop: (id) => { sent.push({ action: "stop", id }); },
    },
    publish: (value) => published.push(value),
    now: clock.now,
    delay: clock.delay,
  });
  open.push(conversation);
  const plays = () => sent.filter((message) => message.action === "play");
  const status = (value: "finished" | "failed" | "muted", id = plays().at(-1)!.id) => conversation.lineEnded(id, value);
  return {
    clock, state, sent, published, requests, synthesized, order, record, startsMs, conversation, plays, status,
    last: () => published.at(-1)!,
    ask: async (text = "Gap ahead?") => { const id = conversation.ask(text, "f1-2025"); await clock.settle(); return id; },
    speaking: () => plays().at(-1)!.line,
    finish: async () => { status("finished"); await clock.settle(); },
    /** Plays everything that is left and returns the lines in order. */
    async drain() {
      const lines: string[] = [];
      for (let id = ""; plays().at(-1) && plays().at(-1)!.id !== id;) {
        id = plays().at(-1)!.id;
        lines.push(plays().at(-1)!.line);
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

test("the acknowledgement waits until the request is sent", async () => {
  const conversation = setup(say("Two seconds."));
  const silent = setup(async function* (_request, clock) {
    await Effect.runPromise(clock.delay(500));
    yield { type: "text", text: "Two seconds." };
  });
  silent.state.sends = false;
  await conversation.ask();
  await silent.ask();
  expect(conversation.synthesized[0]).toBe(checking[0]!);
  expect(silent.requests).toHaveLength(1);
  expect(silent.synthesized).toEqual([]);
});

test("the acknowledgement plays before the model answers, and its wording rotates", async () => {
  const engineer = setup(slow(3_000, "Norris is 1.4 ahead. You are closing."));
  await engineer.ask();
  expect(engineer.speaking()).toBe(checking[0]!);
  expect(engineer.last()).toMatchObject({ phase: "checking", question: "Gap ahead?", answer: "" });
  await engineer.finish();
  await engineer.clock.advance(3_000);
  expect(engineer.last()).toMatchObject({ phase: "answering", answer: "Norris is 1.4 ahead. You are closing." });
  expect(await engineer.drain()).toEqual(["Norris is 1.4 ahead.", "You are closing."]);
  expect(engineer.last()).toMatchObject({ phase: "idle", answer: "Norris is 1.4 ahead. You are closing.", error: null });
  await engineer.ask();
  expect(engineer.speaking()).toBe(checking[1]!);
});

test("a question is announced before the race is read, and not without a session", async () => {
  const engineer = setup(slow(0, "Norris is 1.4 ahead."));
  await engineer.ask();
  expect(engineer.order.slice(0, 2)).toEqual(["asked", "brief"]);
  engineer.order.length = 0;
  engineer.conversation.ask("Gap ahead?", null);
  expect(engineer.order).toEqual([]);
});
test("a callout during the acknowledgement stops it at once and it starts again", async () => {
  const engineer = setup(slow(3_000, "Done."));
  await engineer.ask();
  const { id } = engineer.plays()[0]!;
  engineer.conversation.calloutChanged("Box, box.");
  expect(engineer.sent.at(-1)).toEqual({ action: "stop", id });
  engineer.conversation.calloutChanged(null);
  await engineer.clock.settle();
  expect(engineer.plays()).toHaveLength(2);
  expect(engineer.speaking()).toBe(checking[0]!);
});

test("an answer that arrives during the callout replaces the cut acknowledgement", async () => {
  const engineer = setup(slow(1_000, "One. Two."));
  await engineer.ask();
  engineer.conversation.calloutChanged("Box, box.");
  await engineer.clock.advance(1_000);
  expect(engineer.plays()).toHaveLength(1);
  engineer.conversation.calloutChanged(null);
  expect(await engineer.drain()).toEqual(["One.", "Two."]);
});

test("a callout during a sentence restarts that sentence, not the answer", async () => {
  const engineer = setup(say("One. Two. "));
  await engineer.ask();
  await engineer.finish();
  expect(engineer.speaking()).toBe("One.");
  engineer.conversation.calloutChanged("Box, box.");
  engineer.conversation.calloutChanged(null);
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
  engineer.conversation.calloutChanged("Box, box.");
  second.resolve({ status: "audio", wav: wavOf("Two.") });
  await engineer.clock.advance(1_000);
  expect(engineer.sent).toHaveLength(count);
  engineer.conversation.calloutChanged(null);
  expect(await engineer.drain()).toEqual(["Two."]);
});

test("sentences held longer than their lifetime are not spoken", async () => {
  const engineer = setup(say("One. Two. "));
  await engineer.ask();
  engineer.conversation.calloutChanged("Box, box.");
  await engineer.clock.advance(20_001);
  const count = engineer.plays().length;
  engineer.conversation.calloutChanged(null);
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
  const old = engineer.plays()[0]!.id;
  const second = await engineer.ask("Second?");
  expect(second).not.toBe(first);
  expect(engineer.requests[0]!.signal.aborted).toBe(true);
  expect(engineer.sent).toContainEqual({ action: "stop", id: old });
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

const query = (tool: "get_pace" | "get_lap_trace" | "get_session_history", results: EngineerToolResult<unknown>[]): Script => async function* ({ port }) {
  yield { type: "tool", name: tool };
  results.push(await port.query(tool, {} as never, { lastDiscussedCarId: null }));
  yield { type: "text", text: "I could not read that lap." };
};

test("slow session history only makes that tool unavailable", async () => {
  const results: EngineerToolResult<unknown>[] = [];
  const engineer = setup(query("get_session_history", results));
  engineer.state.query = () => new Promise(() => {});
  await engineer.ask();
  await engineer.clock.advance(3_000);
  expect(results).toMatchObject([{ status: "unavailable" }]);
  expect(engineer.last().error).toBeNull();
});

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
    engineer.conversation.calloutChanged("Box, box.");
    engineer.conversation.calloutChanged(null);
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
  expect(engineer.speaking()).toBe("The gap is two seconds.");
  await engineer.clock.advance(1_000);
  engineer.conversation.calloutChanged("Box, box.");
  engineer.conversation.calloutChanged(null);
  await engineer.clock.advance(1_000);
  expect(await engineer.drain()).toEqual(["The gap is nine seconds."]);
});

test("cancelling while a sentence is being made stops everything about it", async () => {
  const engineer = setup(say("One. Two. "));
  let aborted = false;
  engineer.state.synthesize = async (text, signal) => {
    if (text !== "One.") return { status: "audio", wav: wavOf(text) };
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

test("German ordinals do not end a sentence", async () => {
  const engineer = setup(say("Du bist auf dem 3.", " Platz. Der Abstand ist 2,1. ", "Du holst auf."));
  engineer.state.language = "de";
  await engineer.ask();
  await engineer.finish();
  expect(await engineer.drain()).toEqual(["Du bist auf dem 3. Platz.", "Der Abstand ist 2,1.", "Du holst auf."]);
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
  engineer.conversation.listenerLost();
  engineer.conversation.calloutChanged(null);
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

  engineer.conversation.calloutChanged("Car on your left, hold your line.");
  engineer.conversation.hear({ text: "car on your left hold your line", startedAgoMs: 1_000, mode: "auto" });
  engineer.conversation.calloutChanged(null);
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

test("with a wake phrase he answers only speech that opens with it", async () => {
  const engineer = setup(say("Two seconds."), say("Two seconds."), say("Zwei Sekunden."), say("Two seconds."));
  engineer.state.wakePhrase = true;
  const hear = async (text: string, mode: "auto" | "push-to-talk" = "auto") => {
    engineer.conversation.hear({ text, startedAgoMs: 1_000, mode });
    await engineer.clock.settle();
  };
  for (const chatter of ["what is the gap ahead", "my engineer said the gap is fine", "yeah"]) await hear(chatter);
  engineer.conversation.calloutChanged("Engineer here, box this lap for new tyres.");
  await hear("engineer here box this lap for new tyres");
  engineer.conversation.calloutChanged(null);
  expect(engineer.published).toEqual([]);

  await hear("Hey, race engineer, what's the gap ahead?");
  await hear("Engineer. Fuel?");
  engineer.state.language = "de";
  await hear("Ingenieur, wie viel Sprit habe ich?");
  await hear("how is my pace", "push-to-talk");
  expect(engineer.requests.map(({ text }) => text)).toEqual(["what's the gap ahead?", "Fuel?", "wie viel Sprit habe ich?", "how is my pace"]);
});

test("the wake phrase alone waits six seconds for the question, once", async () => {
  const engineer = setup(say("Two seconds."), say("Two seconds."));
  engineer.state.wakePhrase = true;
  const hear = async (text: string, startedAgoMs: number) => {
    engineer.conversation.hear({ text, startedAgoMs, mode: "auto" });
    await engineer.clock.settle();
  };
  await engineer.clock.advance(10_000);
  await hear("Engineer.", 500);
  await engineer.clock.advance(6_500);
  await hear("how is my pace", 400);
  expect(engineer.requests).toEqual([]);

  await hear("Engineer.", 500);
  await engineer.clock.advance(7_000);
  // Recognised late, but he started speaking in time.
  await hear("how is my pace", 2_000);
  await hear("the weather looks bad", 500);
  expect(engineer.requests.map(({ text }) => text)).toEqual(["how is my pace"]);
});

function wakeable(...scripts: Script[]) {
  const engineer = setup(...scripts);
  engineer.state.wakePhrase = true;
  const hear = async (text: string, mode: "auto" | "push-to-talk" = "auto") => {
    engineer.conversation.hear({ text, startedAgoMs: 500, mode });
    await engineer.clock.settle();
  };
  return { ...engineer, hear };
}

test("speech from before the talk key was pressed leaves the window open for the question", async () => {
  const engineer = wakeable(say("Two seconds."));
  const hear = async (text: string, startedAgoMs: number) => {
    engineer.conversation.hear({ text, startedAgoMs, mode: "auto" });
    await engineer.clock.settle();
  };
  await engineer.clock.advance(10_000);
  engineer.conversation.wake();
  await engineer.clock.advance(1_000);
  await hear("the weather looks bad", 1_301);
  expect(engineer.requests).toEqual([]);
  await hear("how is my pace", 1_300);
  await hear("what a lovely day", 100);
  expect(engineer.requests.map(({ text }) => text)).toEqual(["how is my pace"]);
});

test("the wake phrase alone chimes once and asks nothing, and the follow-up does not chime", async () => {
  const engineer = wakeable(say("Two seconds."));
  await engineer.hear("Hey engineer.");
  expect(await engineer.drain()).toEqual([CHIME]);
  expect(engineer.requests).toEqual([]);
  expect(engineer.published).toEqual([]);
  await engineer.hear("how is my pace");
  await engineer.finish();
  await engineer.finish();
  expect(engineer.plays().map(({ line }) => line)).toEqual([CHIME, checking[0]!, "Two seconds."]);
});

test("the wake phrase with a question chimes before the acknowledgement without holding the question", async () => {
  const engineer = wakeable(say("Two seconds."));
  await engineer.hear("Engineer, how is my pace?");
  expect(engineer.plays().map(({ line }) => line)).toEqual([CHIME]);
  expect(engineer.requests).toHaveLength(1);
  expect(await engineer.drain()).toEqual([CHIME, checking[0]!, "Two seconds."]);
  expect(engineer.sent.filter(({ action }) => action === "stop")).toEqual([]);
  expect(engineer.last()).toMatchObject({ phase: "idle", question: "how is my pace?", answer: "Two seconds." });
});

test("only a wake phrase chimes", async () => {
  const engineer = wakeable(say("Two seconds."));
  await engineer.hear("what is the gap ahead");
  expect(engineer.plays()).toEqual([]);
  await engineer.hear("Engineer, how is my pace?", "push-to-talk");
  expect(await engineer.drain()).not.toContain(CHIME);
  engineer.state.wakePhrase = false;
  await engineer.hear("Engineer, how is my fuel?");
  expect(await engineer.drain()).not.toContain(CHIME);
  expect(engineer.requests).toHaveLength(2);
});

test("the chime waits for a callout, starts again after one, and is dropped when it is late", async () => {
  const engineer = wakeable(say("Two seconds."));
  engineer.conversation.calloutChanged("Box, box.");
  await engineer.hear("Engineer.");
  expect(engineer.sent).toEqual([]);
  engineer.conversation.calloutChanged(null);
  expect(engineer.speaking()).toBe(CHIME);
  engineer.conversation.calloutChanged("Car left.");
  expect(engineer.plays()).toHaveLength(1);
  engineer.conversation.calloutChanged(null);
  expect(await engineer.drain()).toEqual([CHIME]);

  engineer.conversation.calloutChanged("Box, box.");
  await engineer.hear("Engineer.");
  await engineer.clock.advance(3_001);
  const count = engineer.plays().length;
  engineer.conversation.calloutChanged(null);
  expect(engineer.plays()).toHaveLength(count);
});

test("the chime waits for the sentence being spoken", async () => {
  const engineer = wakeable(say("One. Two. "));
  await engineer.ask();
  await engineer.finish();
  await engineer.hear("Engineer.");
  expect(engineer.speaking()).toBe("One.");
  expect(await engineer.drain()).toEqual(["One.", CHIME, "Two."]);
  expect(engineer.last().phase).toBe("idle");
});

test("a failed question lets its chime finish, and cancelling stops it", async () => {
  const engineer = wakeable(slow(5_000, "Never."));
  engineer.state.sessionKey = null;
  await engineer.hear("Engineer, how is my pace?");
  expect(engineer.last()).toMatchObject({ phase: "failed", error: "no-live-session" });
  expect(await engineer.drain()).toEqual([CHIME, failures["no-live-session"]]);

  engineer.state.sessionKey = "session-1";
  await engineer.hear("Engineer, how is my pace?");
  const { id } = engineer.plays().at(-1)!;
  engineer.conversation.cancel();
  expect(engineer.sent).toContainEqual({ action: "stop", id });
});

test("there is no chime without a listener, and a chime that cannot play does not silence the answer", async () => {
  const absent = wakeable(say("Two seconds."));
  absent.state.connected = false;
  await absent.hear("Engineer.");
  await absent.hear("Engineer, how is my pace?");
  expect(absent.plays()).toEqual([]);
  expect(absent.last()).toMatchObject({ phase: "idle", answer: "Two seconds." });

  const muted = wakeable(say("Two seconds."));
  await muted.hear("Engineer, how is my pace?");
  muted.status("muted");
  await muted.clock.settle();
  expect(muted.plays()).toHaveLength(1);
  expect(muted.last()).toMatchObject({ phase: "idle", answer: "Two seconds." });

  const broken = wakeable(say("Two seconds."));
  await broken.hear("Engineer, how is my pace?");
  broken.status("failed");
  await broken.clock.settle();
  expect(await broken.drain()).toEqual([checking[0]!, "Two seconds."]);
});

test("a cut answer goes on where it stopped instead of starting again", async () => {
  const engineer = setup(say("Norris is one point four ahead and you are closing."));
  await engineer.ask();
  await engineer.finish();
  await engineer.clock.advance(2_000);
  engineer.conversation.calloutChanged("Car left.");
  engineer.conversation.calloutChanged(null);
  await engineer.clock.advance(1_000);
  engineer.conversation.calloutChanged("Still there.");
  engineer.conversation.calloutChanged(null);
  await engineer.clock.settle();
  expect(engineer.startsMs.slice(1)).toEqual([0, 1_700, 2_400]);
});

test("the next question knows everything asked and said this session", async () => {
  const engineer = setup(say("Two point one."));
  await engineer.ask("Gap ahead?");
  await engineer.drain();
  engineer.conversation.calloutChanged("Yellow flag.");
  engineer.conversation.calloutChanged(null);
  await engineer.ask("And now?");
  expect(engineer.requests.at(-1)!.sessionLog).toEqual([
    "driver-asked: Gap ahead?", "engineer-answered: Two point one.", "radio-said: Yellow flag.", "driver-asked: And now?",
  ]);
});
