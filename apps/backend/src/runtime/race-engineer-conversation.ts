import { AsyncLocalStorage } from "node:async_hooks";
import { Effect, Fiber } from "effect";
import type { HeardSpeech } from "@raceiq/voice-chat/server";
import type { RadioAnswerEnd } from "@raceiq/live-engineer/server/radio";
import { CALLOUT_LOCALES } from "@raceiq/live-engineer-core/callout-locales";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { spokenWords } from "@raceiq/shared/platform/voice-chat/echo";
import { afterWakePhrase } from "@raceiq/shared/platform/voice-chat/wake-word";
import {
  ENGINEER_ANSWER_TIMEOUT_MS,
  ENGINEER_LAP_QUERY_TIMEOUT_MS,
  ENGINEER_QUERY_TIMEOUT_MS,
  ENGINEER_QUESTION_MAX_CHARS,
  ENGINEER_RETRY_CUTOFF_MS,
  ENGINEER_SENTENCE_TTL_MS,
  ENGINEER_SLOW_ANSWER_MS,
  ENGINEER_SLOW_ANSWER_SAMPLES,
  type EngineerAskError,
  type EngineerBrief,
  type EngineerConversationPhase,
  type EngineerConversationV1,
  type EngineerGap,
  type EngineerQueryPort,
  type EngineerSectionComparison,
  type EngineerToolArgs,
  type EngineerToolData,
  type EngineerToolName,
  type EngineerToolResult,
} from "@raceiq/shared/racing/live/engineer-questions";
import { engineerAnswerFailure, type EngineerAnswerEvent, type EngineerAnswerFailure, type EngineerAnswerRequest, type EngineerExchange } from "./race-engineer-answer";
import type { EngineerRecord } from "./race-engineer-record";
import { SpokenLog, type SpokenLine } from "./race-engineer-echo";
import { AnswerSentences } from "./race-engineer-sentences";
import { WAKE_CHIME } from "./wake-chime";

const SESSION_CHECK_MS = 1_000;
const MODEL_RETRY_DELAY_MS = 500;
const MODEL_ATTEMPTS = 3;
const SYNTHESIS_RETRY_MS = 500;
const PLAYBACK_ATTEMPTS = 2;
/** A resumed answer repeats this much, so a word cut in half is heard whole. */
const RESUME_OVERLAP_MS = 300;
export const REMEMBERED_EXCHANGES = 4;
const WAKE_WINDOW_MS = 6_000;
/** Recognition places the start of speech this much too early at most. */
const WAKE_START_TOLERANCE_MS = 300;
/** Later than this, too little of the wake window is left for the chime to invite a question. */
const CHIME_TTL_MS = WAKE_WINDOW_MS / 2;
/** These read lap files or saved laps, so a slow answer does not mean the live worker is gone. */
const RECORDING_TOOLS: readonly EngineerToolName[] = ["get_lap_trace", "get_car_dynamics", "get_session_history"];

export type SynthesizedSpeech =
  | { status: "audio"; wav: ArrayBuffer }
  | { status: "busy" }
  | { status: "unavailable" };

interface RaceEngineerConversationDeps {
  port: EngineerQueryPort;
  record: EngineerRecord;
  /** Runs before anything is read for the answer, so that a slow source can start now. */
  questionAsked(): void;
  answer(request: EngineerAnswerRequest): AsyncIterable<EngineerAnswerEvent>;
  /** Provider and model that would answer now. */
  modelKey(): string;
  liveGameId(): GameId | null;
  language(): LiveEngineerCalloutLanguage;
  /** Hands-free speech counts only after the wake phrase. */
  needsWakePhrase(): boolean;
  /** Fixed lines come from the callouts' cache; an answer gives way when a callout needs the voice engine. */
  synthesizeFixed(text: string): Promise<SynthesizedSpeech>;
  synthesizeAnswer(text: string, signal: AbortSignal): Promise<SynthesizedSpeech>;
  /** Plays one line at a time and never over a callout. */
  radio: { listening(): boolean; play(id: string, wav: ArrayBuffer, fromMs: number): void; stop(id: string): void };
  publish(conversation: EngineerConversationV1): void;
  now?: () => number;
  delay?: (ms: number) => Effect.Effect<void>;
}

interface Question {
  id: string;
  text: string;
  askedAt: number;
  /** The model is still working. */
  open: boolean;
  fibers: Set<Fiber.Fiber<void>>;
  /** Local ChatGPT access belongs to the request that asked. */
  inContext: <Result>(run: () => Result) => Result;
  acknowledged: boolean;
  tools: Set<string>;
  sentences: string[];
  firstSentenceMs: number | null;
  discussedCarId: string | null;
}

interface Line {
  kind: "chime" | "checking" | "answer" | "failure";
  text: string;
  arrivedAt: number;
  audio: ArrayBuffer | null;
  cut: boolean;
  /** Where a cut answer goes on, so nothing is said twice. */
  resumeAtMs: number;
  failures: number;
  /** Text the model withdrew; it may finish playing but never starts again. */
  withdrawn: boolean;
}

interface Memory {
  sessionKey: string | null;
  exchanges: EngineerExchange[];
  lastDiscussedCarId: string | null;
}

const EMPTY_MEMORY: Memory = { sessionKey: null, exchanges: [], lastDiscussedCarId: null };

/** Letters only, so a name matches however the model writes it. */
function mentions(answer: string, gap: EngineerGap | null): boolean {
  const surname = gap?.name ? spokenWords(gap.name).at(-1) : undefined;
  return surname !== undefined && surname.length > 1 && spokenWords(answer).some((word) => word === surname || word.replace(/['’]s$/, "") === surname);
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/**
 * Owns the whole question and answer conversation.
 *
 * Phase: idle or failed → checking (asked) → answering (first sentence) → idle (spoken, or shown when it cannot be),
 * and checking or answering → failed. The question may be over while its last lines are still being spoken.
 */
export class RaceEngineerConversation {
  private readonly deps: RaceEngineerConversationDeps;
  private readonly now: () => number;
  private readonly delay: (ms: number) => Effect.Effect<void>;
  private readonly spoken: SpokenLog;

  private question: Question | null = null;
  private phase: EngineerConversationPhase = "idle";
  private error: EngineerAskError | null = null;
  private memory: Memory = EMPTY_MEMORY;
  private checkingLines = 0;

  private queue: Line[] = [];
  private playing: { line: Line; id: string; spoken: SpokenLine; startedAt: number } | null = null;
  private preparing: { line: Line; fiber: Fiber.Fiber<void> | null } | null = null;
  private calloutActive = false;
  /** No listener, muted or no voice: the answer is only shown. */
  private textOnly = false;
  /** A question may follow the wake phrase or the talk key as its own sentence when it starts in this window. */
  private awake: { from: number; until: number } | null = null;

  private speed: { modelKey: string; firstSentenceMs: number[] } = { modelKey: "", firstSentenceMs: [] };

  constructor(deps: RaceEngineerConversationDeps) {
    this.deps = deps;
    this.now = deps.now ?? (() => performance.now());
    this.delay = deps.delay ?? ((ms) => Effect.sleep(ms));
    this.spoken = new SpokenLog(this.now);
  }

  ask(text: string, gameId: GameId | null): string {
    this.reset("replaced");
    this.checkModel();
    const question: Question = {
      id: crypto.randomUUID(),
      text,
      askedAt: this.now(),
      open: true,
      fibers: new Set(),
      inContext: AsyncLocalStorage.snapshot(),
      acknowledged: false,
      tools: new Set(),
      sentences: [],
      firstSentenceMs: null,
      discussedCarId: null,
    };
    this.question = question;
    this.textOnly = !this.deps.radio.listening();
    this.setPhase("checking");
    if (gameId === null || this.deps.liveGameId() !== gameId) {
      this.fail(question, "no-live-session");
      return question.id;
    }
    this.deps.record.add("driver-asked", text);
    this.deps.questionAsked();
    this.fork(question, this.delay(ENGINEER_ANSWER_TIMEOUT_MS).pipe(Effect.andThen(Effect.sync(() => { if (this.isOpen(question)) this.fail(question, "timeout"); }))));
    this.fork(question, this.answerQuestion(question));
    return question.id;
  }

  /** Speech the listening socket recognised. */
  hear({ text, startedAgoMs, mode }: HeardSpeech): void {
    const words = spokenWords(text);
    if (words.length === 0) return;
    if (mode === "auto" && this.spoken.isEcho(words, startedAgoMs)) return;
    if (mode === "auto" && this.deps.needsWakePhrase()) return this.hearAddressed(text, startedAgoMs);
    if (mode === "auto" && words.length < 2) return;
    this.askHeard(text);
  }

  /** Opens the same window as the wake phrase on its own. */
  wake(): void {
    if (!this.deps.needsWakePhrase()) return;
    this.openWakeWindow(this.now());
    this.chime();
  }

  private openWakeWindow(from: number): void {
    this.awake = { from, until: this.now() + WAKE_WINDOW_MS };
  }

  private askHeard(question: string): void {
    this.ask(question.trim().slice(0, ENGINEER_QUESTION_MAX_CHARS), this.deps.liveGameId());
  }

  /** Hands-free speech that counts only after the wake phrase. */
  private hearAddressed(text: string, startedAgoMs: number): void {
    const startedAt = this.now() - startedAgoMs;
    const question = afterWakePhrase(text, this.deps.language());
    const { awake } = this;
    // Speech from before the talk key was pressed is not the question, which may still follow.
    if (question === null && awake && startedAt < awake.from - WAKE_START_TOLERANCE_MS) return;
    this.awake = null;
    if (question === null) {
      if (awake && startedAt <= awake.until) this.askHeard(text);
      return;
    }
    if (question === "") this.openWakeWindow(startedAt);
    else this.askHeard(question);
    // Asking clears everything queued, so the chime comes after it and goes to the front.
    this.chime();
  }

  cancel(): void {
    if (this.question && (this.phase === "checking" || this.phase === "answering")) return this.fail(this.question, "cancelled");
    this.reset("cleared");
    this.setPhase("idle");
  }

  /** The radio has already cut the line that was playing, so it starts again when the channel is free. */
  calloutChanged(text: string | null): void {
    this.calloutActive = text !== null;
    this.spoken.endCallouts();
    if (text === null) return this.playNext();
    this.deps.record.add("radio-said", text);
    this.spoken.start(text, true);
    const playedMs = this.playing ? this.now() - this.playing.startedAt : 0;
    const line = this.stopPlaying();
    if (!line) return;
    line.cut = true;
    if (line.kind === "answer") line.resumeAtMs += Math.max(0, playedMs - RESUME_OVERLAP_MS);
    this.requeue(line);
  }

  lineEnded(id: string, status: RadioAnswerEnd): void {
    if (this.playing?.id !== id) return;
    const { line, spoken } = this.playing;
    this.playing = null;
    this.spoken.end(spoken);
    if (status === "finished" || (status === "failed" && line.kind === "chime")) return this.playNext();
    if (status === "muted" || ++line.failures >= PLAYBACK_ATTEMPTS) return this.showOnly();
    this.requeue(line);
    this.playNext();
  }

  listenerLost(): void {
    if (this.playing) this.spoken.end(this.playing.spoken);
    this.playing = null;
    this.showOnly();
  }

  /** The slow warning belongs to one model. */
  settingsChanged(): void {
    if (this.checkModel()) this.publish();
  }

  // Question

  private answerQuestion(question: Question): Effect.Effect<void> {
    const readBrief = () => this.readBrief();
    const readLog = () => this.deps.record.read();
    const watch = (sessionKey: string) => this.watchSession(question, sessionKey);
    const stream = (brief: EngineerBrief, sessionLog: string[], signal: AbortSignal) => this.streamAnswer(question, brief, sessionLog, signal);
    return Effect.gen({ self: this }, function* () {
      const brief = yield* Effect.promise(readBrief);
      if (!this.isOpen(question)) return;
      if (!brief) return this.fail(question, "no-live-session");
      const sessionLog = yield* Effect.promise(readLog);
      if (!this.isOpen(question)) return;
      if (this.memory.sessionKey !== brief.sessionKey) this.memory = { ...EMPTY_MEMORY, sessionKey: brief.sessionKey };
      this.fork(question, watch(brief.sessionKey));
      for (let attempt = 1; ; attempt++) {
        const failure = yield* Effect.promise((signal) => question.inContext(() => stream(brief, sessionLog, signal)));
        if (!failure || !this.isOpen(question)) return;
        const retry = failure.retryable && attempt < MODEL_ATTEMPTS && question.sentences.length === 0
          && this.now() - question.askedAt + MODEL_RETRY_DELAY_MS < ENGINEER_RETRY_CUTOFF_MS;
        if (!retry) return this.fail(question, failure.code);
        yield* this.delay(MODEL_RETRY_DELAY_MS);
      }
    });
  }

  private async streamAnswer(question: Question, brief: EngineerBrief, sessionLog: string[], signal: AbortSignal): Promise<EngineerAnswerFailure | null> {
    const enough = new AbortController();
    // Not AbortSignal.any(): Bun can collect a derived signal before it fires.
    const stop = () => enough.abort(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    const language = this.deps.language();
    let sentences = new AnswerSentences(language);
    try {
      const events = this.deps.answer({
        questionId: question.id,
        text: question.text,
        brief,
        sessionLog,
        port: this.portFor(question),
        exchanges: this.memory.exchanges,
        lastDiscussedCarId: this.memory.lastDiscussedCarId,
        language: this.answerLocale(),
        signal: enough.signal,
      });
      for await (const event of events) {
        if (signal.aborted || !this.isOpen(question)) return null;
        sentences = this.follow(question, event, sentences);
        if (!sentences.limited) continue;
        enough.abort();
        return this.completeAnswer(question, brief);
      }
      if (signal.aborted || !this.isOpen(question)) return null;
      this.addSentences(question, sentences.finish());
      return this.completeAnswer(question, brief);
    } catch (error) {
      if (signal.aborted || !this.isOpen(question)) return null;
      return engineerAnswerFailure(error);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  private follow(question: Question, event: EngineerAnswerEvent, sentences: AnswerSentences): AnswerSentences {
    if (event.type === "sent") this.acknowledge(question);
    if (event.type === "text") this.addSentences(question, sentences.push(event.text));
    if (event.type !== "tool") return sentences;
    question.tools.add(event.name);
    // Text before a tool call is chatter, not the answer.
    this.discardAnswer(question);
    return new AnswerSentences(this.deps.language());
  }

  /** Spoken once the request is on its way, so it never delays the answer. */
  private acknowledge(question: Question): void {
    if (question.acknowledged) return;
    question.acknowledged = true;
    const { checking } = this.lines();
    this.speak("checking", checking[this.checkingLines++ % checking.length]!);
  }

  private addSentences(question: Question, sentences: readonly string[]): void {
    if (sentences.length === 0) return;
    question.firstSentenceMs ??= this.now() - question.askedAt;
    question.sentences.push(...sentences);
    this.setPhase("answering");
    for (const sentence of sentences) this.speak("answer", sentence);
  }

  private discardAnswer(question: Question): void {
    if (question.sentences.length === 0) return;
    question.sentences = [];
    question.firstSentenceMs = null;
    this.queue = this.queue.filter((line) => line.kind !== "answer");
    if (this.playing?.line.kind === "answer") this.playing.line.withdrawn = true;
    this.setPhase("checking");
  }

  private completeAnswer(question: Question, brief: EngineerBrief): EngineerAnswerFailure | null {
    if (question.sentences.length === 0) return { code: "provider-failed", retryable: false };
    const answer = question.sentences.join(" ");
    this.deps.record.add("engineer-answered", answer);
    const named = [brief.ahead, brief.behind].filter((gap) => mentions(answer, gap));
    this.memory = {
      sessionKey: brief.sessionKey,
      exchanges: [...this.memory.exchanges, { question: question.text, answer }].slice(-REMEMBERED_EXCHANGES),
      lastDiscussedCarId: question.discussedCarId ?? (named.length === 1 ? named[0]!.carId : null) ?? this.memory.lastDiscussedCarId,
    };
    this.speed.firstSentenceMs = [...this.speed.firstSentenceMs, question.firstSentenceMs!].slice(-ENGINEER_SLOW_ANSWER_SAMPLES);
    question.open = false;
    this.log(question, "answered");
    this.publish();
    this.playNext();
    return null;
  }

  private fail(question: Question, code: EngineerAskError): void {
    if (this.question !== question || this.phase === "failed" || this.phase === "idle") return;
    question.open = false;
    this.interrupt(question);
    this.queue = [];
    if (code === "no-live-session" || code === "session-changed") this.memory = EMPTY_MEMORY;
    if (!this.keepsPlayingAfter(code)) this.stopPlaying();
    this.error = code;
    this.setPhase("failed");
    this.log(question, code);
    this.speak("failure", this.lines().failures[code]);
  }

  private keepsPlayingAfter(code: EngineerAskError): boolean {
    // What is being said is still true when only the model failed.
    if (code === "provider-failed" || code === "timeout" || code === "missing-provider") return true;
    return code !== "cancelled" && this.playing?.line.kind === "chime";
  }

  private reset(outcome: string): void {
    const { question } = this;
    if (question?.open) this.log(question, outcome);
    if (question) {
      question.open = false;
      this.interrupt(question);
    }
    this.question = null;
    this.error = null;
    this.queue = [];
    this.stopPlaying();
    this.stopPreparing();
  }

  private isOpen(question: Question): boolean {
    return this.question === question && question.open;
  }

  private fork(question: Question, effect: Effect.Effect<void>): void {
    question.fibers.add(Effect.runFork(effect));
  }

  private interrupt(question: Question): void {
    for (const fiber of question.fibers) Effect.runFork(Fiber.interrupt(fiber));
    question.fibers.clear();
  }

  // Session

  /** Runs until the last line has been spoken, because the answer describes this session. */
  private watchSession(question: Question, sessionKey: string): Effect.Effect<void> {
    const readBrief = () => this.readBrief();
    return Effect.gen({ self: this }, function* () {
      while (true) {
        yield* this.delay(SESSION_CHECK_MS);
        const brief = yield* Effect.promise(readBrief);
        if (brief?.sessionKey !== sessionKey) return this.fail(question, brief ? "session-changed" : "no-live-session");
      }
    });
  }

  private async readBrief(): Promise<EngineerBrief | null> {
    const result = await this.within(ENGINEER_QUERY_TIMEOUT_MS, () => this.deps.port.brief());
    return result.status === "done" ? result.value : null;
  }

  private portFor(question: Question): EngineerQueryPort {
    const query = async <Name extends EngineerToolName>(
      tool: Name,
      args: EngineerToolArgs[Name],
      context: { lastDiscussedCarId: string | null },
    ): Promise<EngineerToolResult<EngineerToolData[Name]>> => {
      const readsRecording = RECORDING_TOOLS.includes(tool);
      const result = await this.within(readsRecording ? ENGINEER_LAP_QUERY_TIMEOUT_MS : ENGINEER_QUERY_TIMEOUT_MS, () => this.deps.port.query(tool, args, context));
      if (result.status === "done") {
        if ((tool === "get_gaps" || tool === "compare_section") && result.value.status === "ok") question.discussedCarId = (result.value.data as EngineerGap | EngineerSectionComparison).carId;
        return result.value;
      }
      if (result.status === "expired" && readsRecording) return { status: "unavailable", reason: "Reading the recording took too long." };
      this.fail(question, "no-live-session");
      return { status: "unavailable", reason: "The live session ended." };
    };
    return { brief: () => this.deps.port.brief(), query };
  }

  private async within<Value>(ms: number, run: () => Promise<Value>): Promise<{ status: "done"; value: Value } | { status: "expired" | "rejected" }> {
    const { promise: expired, resolve: expire } = Promise.withResolvers<{ status: "expired" }>();
    const timer = Effect.runFork(this.delay(ms).pipe(Effect.andThen(Effect.sync(() => expire({ status: "expired" })))));
    try {
      return await Promise.race([run().then((value) => ({ status: "done" as const, value })), expired]);
    } catch {
      return { status: "rejected" };
    } finally {
      Effect.runFork(Fiber.interrupt(timer));
    }
  }

  // Speech

  private speak(kind: Line["kind"], text: string): void {
    if (this.textOnly) return this.settle();
    this.queue.push({ kind, text, arrivedAt: this.now(), audio: null, cut: false, resumeAtMs: 0, failures: 0, withdrawn: false });
    this.playNext();
  }

  private chime(): void {
    if (!this.deps.radio.listening()) return;
    const line: Line = { kind: "chime", text: "", arrivedAt: this.now(), audio: WAKE_CHIME, cut: false, resumeAtMs: 0, failures: 0, withdrawn: false };
    this.queue = [line, ...this.queue.filter(({ kind }) => kind !== "chime")];
    this.playNext();
  }

  private playNext(): void {
    if (this.calloutActive || this.playing) return this.prepareNext();
    const now = this.now();
    this.queue = this.queue.filter((line) => now - line.arrivedAt <= (line.kind === "chime" ? CHIME_TTL_MS : ENGINEER_SENTENCE_TTL_MS));
    if (this.queue[0]?.kind === "checking" && this.queue[0].cut && this.queue.length > 1) this.queue.shift();
    const [line] = this.queue;
    if (!line) return this.settle();
    if (!line.audio) return this.prepareNext();
    this.queue.shift();
    const id = crypto.randomUUID();
    this.playing = { line, id, spoken: this.spoken.start(line.text, false), startedAt: this.now() };
    this.deps.radio.play(id, line.audio, line.resumeAtMs);
    this.prepareNext();
  }

  private stopPlaying(): Line | null {
    if (!this.playing) return null;
    const { line, id, spoken } = this.playing;
    this.playing = null;
    this.spoken.end(spoken);
    this.deps.radio.stop(id);
    return line;
  }

  private requeue(line: Line): void {
    if (line.withdrawn) return this.prepareNext();
    this.queue.unshift(line);
    this.prepareNext();
  }

  /** Nothing more is spoken for this question. */
  private showOnly(): void {
    this.textOnly = true;
    this.queue = [];
    this.stopPreparing();
    this.settle();
  }

  /** The conversation ends once the model is done and nothing is left to say. */
  private settle(): void {
    const { question } = this;
    if (!question || question.open || this.playing || this.queue.length > 0) return;
    this.interrupt(question);
    if (this.phase === "answering") this.setPhase("idle");
  }

  private isWanted(line: Line): boolean {
    return this.playing?.line === line || this.queue.includes(line);
  }

  /** The voice engine makes one line at a time, so the next one starts when this one is complete. */
  private prepareNext(): void {
    if (this.preparing) {
      if (this.isWanted(this.preparing.line)) return;
      this.stopPreparing();
    }
    const line = this.queue.find((candidate) => candidate.audio === null);
    if (!line) return;
    const preparing: NonNullable<typeof this.preparing> = { line, fiber: null };
    this.preparing = preparing;
    preparing.fiber = Effect.runFork(this.prepare(line).pipe(Effect.andThen(Effect.sync(() => {
      if (this.preparing !== preparing) return;
      this.preparing = null;
      this.prepareNext();
    }))));
  }

  private stopPreparing(): void {
    const { preparing } = this;
    this.preparing = null;
    if (preparing?.fiber) Effect.runFork(Fiber.interrupt(preparing.fiber));
  }

  private prepare(line: Line): Effect.Effect<void> {
    const synthesize = (signal: AbortSignal) => this.synthesize(line, signal);
    return Effect.gen({ self: this }, function* () {
      while (this.isWanted(line)) {
        const speech = yield* Effect.promise(synthesize);
        if (!this.isWanted(line)) return;
        if (speech.status === "unavailable") {
          if (this.playing) {
            this.textOnly = true;
            this.queue = [];
          } else this.showOnly();
          return;
        }
        if (speech.status === "audio") {
          line.audio = speech.wav;
          return this.playNext();
        }
        yield* this.delay(SYNTHESIS_RETRY_MS);
        this.playNext();
      }
    });
  }

  private synthesize(line: Line, signal: AbortSignal): Promise<SynthesizedSpeech> {
    const speech = line.kind === "answer" ? this.deps.synthesizeAnswer(line.text, signal) : this.deps.synthesizeFixed(line.text);
    return speech.catch(() => ({ status: "unavailable" as const }));
  }

  /** Answers are written in the language the voice speaks. */
  private answerLocale(): string {
    const language = this.deps.language();
    return language === "pt" ? "pt-PT" : language;
  }

  private lines() {
    return CALLOUT_LOCALES[this.deps.language()].engineerQuestion;
  }

  // State

  private checkModel(): boolean {
    const modelKey = this.deps.modelKey();
    if (this.speed.modelKey === modelKey) return false;
    this.speed = { modelKey, firstSentenceMs: [] };
    return true;
  }

  private setPhase(phase: EngineerConversationPhase): void {
    this.phase = phase;
    this.publish();
  }

  private publish(): void {
    const { firstSentenceMs } = this.speed;
    this.deps.publish({
      type: "race-engineer-conversation",
      questionId: this.question?.id ?? null,
      phase: this.phase,
      question: this.question?.text ?? null,
      answer: this.question?.sentences.join(" ") ?? "",
      error: this.error,
      modelSlow: firstSentenceMs.length >= ENGINEER_SLOW_ANSWER_SAMPLES && median(firstSentenceMs) > ENGINEER_SLOW_ANSWER_MS,
    });
  }

  private log(question: Question, outcome: string): void {
    const firstSentence = question.firstSentenceMs === null ? "none" : Math.round(question.firstSentenceMs);
    console.log(`[RaceEngineer] question=${question.id} outcome=${outcome} tools=${[...question.tools].join(",") || "none"} firstSentenceMs=${firstSentence}`);
  }
}
