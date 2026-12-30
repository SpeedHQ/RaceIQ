import { RequestContext } from "@mastra/core/request-context";
import { ModelRouterLanguageModel } from "@mastra/core/llm";

import type { AiFeature, ResolvedAi } from "@raceiq/assistant/ai/ai-types";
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
