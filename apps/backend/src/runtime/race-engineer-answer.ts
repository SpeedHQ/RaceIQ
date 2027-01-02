import { RequestContext } from "@mastra/core/request-context";
import { APICallError } from "ai";
import { Effect } from "effect";
import { resolveAi, selectedAiSettings } from "@raceiq/assistant/ai/ai-runtime";
import { buildEngineerStreamOptions } from "@raceiq/assistant/ai/chat-stream-options";
import { createModelContext } from "@raceiq/assistant/ai/model-provider";
import { AiProviderError, type AiProviderErrorCode } from "@raceiq/assistant/ai/provider-error";
import { liveRaceEngineerPrepareStep } from "@raceiq/assistant/mastra/agents/live-race-engineer";
import { ENGINEER_TURN_KEY, type EngineerTurn } from "@raceiq/assistant/mastra/tools/race-engineer-live";
import { lapDetector } from "@raceiq/backend-core/telemetry/live-pipeline";
import { loadSettings, type AppSettings } from "@raceiq/runtime-config/settings";
import type { EngineerAskError } from "@raceiq/shared/racing/live/engineer-questions";
import { liveRaceEngineerRuntimeAgent } from "../ai/agents";
import { bindEarlierLaps, bindSessionLaps } from "./race-engineer-laps";

export interface EngineerExchange {
  question: string;
  answer: string;
}

export interface EngineerAnswerRequest extends EngineerTurn {
  questionId: string;
  text: string;
  exchanges: readonly EngineerExchange[];
  /** Aborts at the deadline, on cancellation and once the answer is long enough. */
  signal: AbortSignal;
}

export type EngineerAnswerEvent = { type: "text"; text: string } | { type: "tool"; name: string } | { type: "sent" };

export interface EngineerAnswerFailure {
  code: Extract<EngineerAskError, "missing-provider" | "provider-failed" | "timeout">;
  retryable: boolean;
}

const NOT_CONFIGURED: readonly AiProviderErrorCode[] = ["missing-provider", "missing-model", "missing-api-key", "unsupported-provider"];

export function engineerAnswerFailure(error: unknown): EngineerAnswerFailure {
  if (error instanceof AiProviderError) {
    if (NOT_CONFIGURED.includes(error.code)) return { code: "missing-provider", retryable: false };
    return { code: error.code === "timeout" ? "timeout" : "provider-failed", retryable: error.isRetryable };
  }
  return { code: "provider-failed", retryable: APICallError.isInstance(error) && error.isRetryable };
}

export function engineerModelKey(settings: AppSettings = loadSettings()): string {
  const { provider, model } = selectedAiSettings(settings, "raceEngineer");
  return `${provider}/${model}`;
}

const TOOL_MARKUP_START = "<｜";

/** DeepSeek can write a tool call as text when no tool is left to call; that must never be read aloud. */
export function withoutToolMarkup(): (text: string) => string {
  let held = "";
  let isMarkup = false;
  return (text) => {
    if (isMarkup) return "";
    const whole = held + text;
    const start = whole.indexOf(TOOL_MARKUP_START);
    isMarkup = start >= 0;
    held = !isMarkup && whole.endsWith("<") ? "<" : "";
    return isMarkup ? whole.slice(0, start) : whole.slice(0, whole.length - held.length);
  };
}

/** The live tools still answer when the recorded laps cannot be read. */
function savedOr<Value>(what: string, read: () => Promise<Value>, fallback: Value): Promise<Value> {
  return Effect.runPromise(Effect.tryPromise(read).pipe(
    Effect.catch((error) => Effect.sync(() => { console.warn(`[RaceEngineer] The ${what} are not available:`, error); return fallback; })),
  ));
}

async function bindSavedLaps(context: RequestContext, question: string, lapNumberOffset: number): Promise<Pick<EngineerTurn, "sessionLaps" | "allTimeBest">> {
  const { session } = lapDetector;
  if (!session?.gameId) return {};
  const live = { gameId: session.gameId, sessionId: session.sessionId, carId: session.carId, trackId: session.trackId };
  const sessionLaps = await savedOr("saved laps", () => bindSessionLaps(context, live, question, lapNumberOffset), []);
  return { sessionLaps, allTimeBest: await savedOr("earlier laps", () => bindEarlierLaps(context, live), null) };
}

/** The model call starts after the stream opens: 1 ms later, or 75 ms for the first question. */
const REQUEST_LEAVES_MS = 100;

/** Streams one answer from the selected Race Engineer model. */
export async function* answerWithModel(request: EngineerAnswerRequest, settings: AppSettings = loadSettings()): AsyncGenerator<EngineerAnswerEvent> {
  const { questionId, text, exchanges, signal, ...turn } = request;
  const ai = await resolveAi("raceEngineer", settings, undefined, (usage) => {
    if (usage) console.log(`[RaceEngineer] question=${questionId} model=${usage.model} input=${usage.inputTokens} cached=${usage.cachedInputTokens} output=${usage.outputTokens}`);
  });
  signal.throwIfAborted();
  const requestContext = new RequestContext();
  createModelContext(ai, requestContext, signal);
  const saved = await bindSavedLaps(requestContext, text, turn.brief.lapNumberOffset);
  signal.throwIfAborted();
  requestContext.set(ENGINEER_TURN_KEY, { ...turn, ...saved } satisfies EngineerTurn);
  const { reasons, modelSettings, providerOptions } = buildEngineerStreamOptions(ai.provider, ai.model);
  const messages = [
    ...exchanges.flatMap(({ question, answer }) => [
      { role: "user" as const, content: question },
      { role: "assistant" as const, content: answer },
    ]),
    { role: "user" as const, content: text },
  ];
  const output = await liveRaceEngineerRuntimeAgent.stream(messages, {
    requestContext,
    abortSignal: signal,
    modelSettings,
    providerOptions,
    prepareStep: liveRaceEngineerPrepareStep(reasons ? modelSettings.maxOutputTokens : undefined),
  });
  const spoken = withoutToolMarkup();
  for await (const chunk of output.fullStream as AsyncIterable<{ type: string; payload?: Record<string, unknown> }>) {
    const { type, payload } = chunk;
    if (type === "error") throw payload?.error;
    if (type === "start") {
      await Effect.runPromise(Effect.sleep(REQUEST_LEAVES_MS));
      yield { type: "sent" };
    }
    if (type === "text-delta" && typeof payload?.text === "string") {
      const plain = spoken(payload.text);
      if (plain) yield { type: "text", text: plain };
    }
    if (type === "tool-call") yield { type: "tool", name: String(payload?.toolName) };
  }
}
