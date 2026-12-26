import { RequestContext } from "@mastra/core/request-context";
import { ModelRouterLanguageModel } from "@mastra/core/llm";

import type {
  AiFeature,
  AiResult,
  ChatRequest,
  ResolvedAi,
  StructuredRequest,
  TextRequest,
} from "@raceiq/assistant/ai/ai-types";
import { resolveAi } from "./ai-runtime";
import { AiProviderError } from "@raceiq/assistant/ai/provider-error";
import {
  getResolvedAiInternals,
  RESOLVED_AI_MODEL_CONTEXT_KEY,
} from "./resolved-ai-internals";
import {
  modelFromRequestContext,
  type BoundMastraModel,
  type MastraRequestContext,
} from "../mastra/model";

/**
 * Resolve the Mastra model for one feature. A model already bound to this
 * request wins so request-scoped credentials and endpoints remain intact.
 */
export async function getModel(
  feature: AiFeature,
  requestContext?: MastraRequestContext,
): Promise<BoundMastraModel> {
  const boundModel = modelFromRequestContext(requestContext);
  if (boundModel !== undefined) return boundModel;

  const ai = await resolveAi(feature);
  const model = getResolvedAiInternals(ai)?.model;
  if (model !== undefined) return model;

  throw new AiProviderError(
    `Mastra model is not supported for ${ai.provider} provider on ${feature} feature.`,
    {
      code: "unsupported-operation",
      provider: ai.provider,
      modelId: ai.model,
    },
  );
}

/**
 * The SDK hands providers a signal derived from the caller's, and Bun can collect
 * that before it fires, which leaves the request running and billed.
 */
function withRequestSignal(bound: BoundMastraModel, signal: AbortSignal): BoundMastraModel {
  const model: object = typeof bound === "object" && "doStream" in bound
    ? bound
    : new ModelRouterLanguageModel(bound as ConstructorParameters<typeof ModelRouterLanguageModel>[0]);
  return new Proxy(model, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== "function") return value;
      if (property !== "doStream" && property !== "doGenerate") return value.bind(target);
      return (options: object) => value.call(target, { ...options, abortSignal: signal });
    },
  }) as BoundMastraModel;
}

/**
 * Bind a resolved provider model to a request context without exposing
 * provider credentials or configuration to Mastra agents.
 */
export function createModelContext(
  ai: ResolvedAi,
  context?: RequestContext,
  signal?: AbortSignal,
): RequestContext | undefined {
  const bound = getResolvedAiInternals(ai)?.model;
  if (bound === undefined) return undefined;

  const requestContext = context ?? new RequestContext();
  if (signal) requestContext.set(RESOLVED_AI_MODEL_CONTEXT_KEY, withRequestSignal(bound, signal));
  else requestContext.set(RESOLVED_AI_MODEL_CONTEXT_KEY, bound);
  return requestContext;
}

type MastraResult = {
  analysis?: unknown;
  text?: unknown;
  object?: unknown;
  usage?: unknown;
};

function usageFor(result: MastraResult["usage"], model: string): AiResult["usage"] {
  const usage = result && typeof result === "object" ? result as Record<string, unknown> : {};
  const numberFor = (...keys: string[]) => {
    for (const key of keys) {
      if (typeof usage[key] === "number") return usage[key] as number;
    }
    return 0;
  };
  return {
    inputTokens: numberFor("inputTokens", "promptTokens"),
    outputTokens: numberFor("outputTokens", "completionTokens"),
    costUsd: numberFor("costUsd"),
    durationMs: numberFor("durationMs"),
    model,
  };
}

function textFor(result: MastraResult): string {
  if (typeof result.analysis === "string") return result.analysis;
  if (typeof result.text === "string") return result.text;
  if (result.object !== undefined) {
    return typeof result.object === "string" ? result.object : JSON.stringify(result.object) ?? "";
  }
  return "";
}

export async function runAiChat(
  ai: ResolvedAi,
  _input: ChatRequest,
  runMastra: (context: RequestContext) => Promise<Response>,
): Promise<Response> {

  const context = createModelContext(ai);
  if (!context) {
    throw new AiProviderError(
      `Chat is not supported for ${ai.provider} provider on ${ai.feature} feature.`,
      { code: "unsupported-operation", provider: ai.provider, modelId: ai.model },
    );
  }
  return runMastra(context);
}


function normalizeMastraResult(result: MastraResult, model: string): AiResult {
  if (
    typeof result.analysis === "string"
    && result.usage
    && typeof result.usage === "object"
    && "costUsd" in result.usage
    && "durationMs" in result.usage
    && "model" in result.usage
  ) {
    return result as AiResult;
  }
  return {
    analysis: textFor(result),
    usage: usageFor(result.usage, model),
  };
}

export async function runAiText(
  ai: ResolvedAi,
  input: TextRequest,
  runMastra: (context: RequestContext) => Promise<unknown>,
): Promise<AiResult> {
  const internals = getResolvedAiInternals(ai);
  if (!internals?.model) return ai.generateText(input);

  const context = createModelContext(ai);
  if (!context) {
    throw new AiProviderError(
      `Text generation is not supported for ${ai.provider} provider on ${ai.feature} feature.`,
      { code: "unsupported-operation", provider: ai.provider, modelId: ai.model },
    );
  }
  const result = await runMastra(context) as MastraResult;
  return normalizeMastraResult(result, ai.model);
}

export async function runAiStructured(
  ai: ResolvedAi,
  input: StructuredRequest<unknown>,
  runMastra: (context: RequestContext) => Promise<unknown>,
): Promise<AiResult> {

  const internals = getResolvedAiInternals(ai);
  if (!internals?.model) return ai.generateStructured(input);

  const context = createModelContext(ai);
  if (!context) {
    throw new AiProviderError(
      `Structured generation is not supported for ${ai.provider} provider on ${ai.feature} feature.`,
      { code: "unsupported-operation", provider: ai.provider, modelId: ai.model },
    );
  }
  const result = await runMastra(context) as MastraResult;
  return normalizeMastraResult(result, ai.model);
}
