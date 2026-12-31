import { APICallError } from "ai";
import { Agent } from "@mastra/core/agent";
import { AiProviderError } from "@raceiq/assistant/ai/provider-error";
import { getMastraModelId, type BoundMastraModel } from "../mastra/model";
import {
  runGeminiRequest,
  runOpenAiCompatible,
  type AiResult,
} from "@raceiq/assistant/ai/providers";
import type {
  AiFeature,
  AiProvider,
  ResolvedAi,
  StructuredRequest,
  TextRequest,
} from "@raceiq/assistant/ai/ai-types";
import { baseUrlFor } from "@raceiq/assistant/ai/provider-endpoints";
import { describeCompatibleApiFailure } from "@raceiq/assistant/ai/provider-capabilities";
import { DEFAULT_RETRY_POLICY, isRetryableStatus, parseRetryAfter, retryDelayMs } from "./provider-resilience";
import type { LocalReasoningPolicy } from "./lm-studio-reasoning";
import { setResolvedAiInternals } from "./resolved-ai-internals";
import type { ChatGptSubscriptionAdapter } from "./chatgpt-subscription-adapter";

type ProviderAdapterConfig = {
  feature: AiFeature;
  model: string;
  thinkingBudget?: number | null;
};

function promptFor(input: TextRequest): string {
  return input.system ? `${input.system}\n\n${input.prompt}` : input.prompt;
}

function runCompatibleText(
  input: TextRequest,
  model: string,
  endpoint: string,
  apiKey: string | undefined,
): Promise<AiResult> {
  return runOpenAiCompatible({
    prompt: promptFor(input),
    apiKey,
    endpoint,
    model,
    temperature: input.temperature,
    maxOutputTokens: input.maxOutputTokens,
  });
}

function runCompatibleStructured<T>(
  input: StructuredRequest<T>,
  model: string,
  endpoint: string,
  apiKey: string | undefined,
): Promise<AiResult> {
  return runOpenAiCompatible({
    prompt: promptFor(input),
    apiKey,
    endpoint,
    model,
    schema: input.schema as unknown as object,
    schemaName: input.schemaName,
    temperature: input.temperature,
    maxOutputTokens: input.maxOutputTokens,
  });
}

export class GeminiProviderAdapter {
  readonly feature: AiFeature;
  readonly provider: AiProvider = "gemini";
  readonly model: string;
  readonly mastraModel: BoundMastraModel;
  readonly #apiKey: string;
  readonly #thinkingBudget: number | null;

  constructor(config: ProviderAdapterConfig & { apiKey: string }) {
    this.feature = config.feature;
    this.model = config.model;
    this.#apiKey = config.apiKey;
    this.#thinkingBudget = config.thinkingBudget ?? null;
    this.mastraModel = getMastraModelId({
      provider: this.provider,
      model: this.model,
      apiKey: this.#apiKey,
    });
  }

  // fallow-ignore-next-line unused-class-member -- provider-adapters.ts calls this through the resolved AI adapter
  generateText(input: TextRequest): Promise<AiResult> {
    return runGeminiRequest({
      prompt: promptFor(input),
      apiKey: this.#apiKey,
      model: this.model,
      temperature: input.temperature,
      maxOutputTokens: input.maxOutputTokens,
      thinkingBudget: input.thinkingBudget ?? this.#thinkingBudget,
    });
  }

  // fallow-ignore-next-line unused-class-member -- provider-adapters.ts calls this through the resolved AI adapter
  generateStructured<T>(input: StructuredRequest<T>): Promise<AiResult> {
    return runGeminiRequest({
      prompt: promptFor(input),
      apiKey: this.#apiKey,
      model: this.model,
      schema: input.schema as unknown as object,
      temperature: input.temperature,
      maxOutputTokens: input.maxOutputTokens,
      thinkingBudget: input.thinkingBudget ?? this.#thinkingBudget,
    });
  }
}

export class OpenAiProviderAdapter {
  readonly feature: AiFeature;
  readonly provider: AiProvider = "openai";
  readonly model: string;
  readonly mastraModel: BoundMastraModel;
  readonly #apiKey: string;

  constructor(config: ProviderAdapterConfig & { apiKey: string }) {
    this.feature = config.feature;
    this.model = config.model;
    this.#apiKey = config.apiKey;
    this.mastraModel = getMastraModelId({
      provider: this.provider,
      model: this.model,
      apiKey: this.#apiKey,
    });
  }

  // fallow-ignore-next-line unused-class-member -- provider-adapters.ts calls this through the resolved AI adapter
  generateText(input: TextRequest): Promise<AiResult> {
    return runOpenAiCompatible({
      prompt: promptFor(input),
      apiKey: this.#apiKey,
      model: this.model,
      temperature: input.temperature,
      maxOutputTokens: input.maxOutputTokens,
    });
  }

  // fallow-ignore-next-line unused-class-member -- provider-adapters.ts calls this through the resolved AI adapter
  generateStructured<T>(input: StructuredRequest<T>): Promise<AiResult> {
    return runOpenAiCompatible({
      prompt: promptFor(input),
      apiKey: this.#apiKey,
      model: this.model,
      schema: input.schema as unknown as object,
      schemaName: input.schemaName,
      temperature: input.temperature,
      maxOutputTokens: input.maxOutputTokens,
    });
  }
}

export class OpenAiCompatibleProviderAdapter {
  readonly feature: AiFeature;
  readonly provider: AiProvider = "openai-compatible";
  readonly model: string;
  readonly mastraModel: BoundMastraModel;
  readonly #endpoint: string;
  readonly #apiKey?: string;

  constructor(config: ProviderAdapterConfig & { endpoint: string; apiKey?: string; reasoningPolicy?: LocalReasoningPolicy }) {
    this.feature = config.feature;
    this.model = config.model;
    this.#endpoint = config.endpoint;
    this.#apiKey = config.apiKey;
    this.mastraModel = getMastraModelId({
      provider: this.provider,
      model: this.model,
      localEndpoint: this.#endpoint,
      apiKey: this.#apiKey,
      reasoningPolicy: config.reasoningPolicy,
    });
  }

  generateText(input: TextRequest): Promise<AiResult> {
    return runCompatibleText(input, this.model, this.#endpoint, this.#apiKey);
  }

  // fallow-ignore-next-line unused-class-member -- provider-adapters.ts calls this through the resolved AI adapter
  generateStructured<T>(input: StructuredRequest<T>): Promise<AiResult> {
    return runCompatibleStructured(input, this.model, this.#endpoint, this.#apiKey);
  }
}

export class AnthropicProviderAdapter {
  readonly feature: AiFeature;
  readonly provider: AiProvider = "anthropic";
  readonly model: string;
  readonly mastraModel: BoundMastraModel;
  readonly #agent: Agent;

  constructor(config: ProviderAdapterConfig & { apiKey: string }) {
    this.feature = config.feature;
    this.model = config.model;
    this.mastraModel = getMastraModelId({ provider: this.provider, model: this.model, apiKey: config.apiKey });
    this.#agent = new Agent({
      id: "anthropic-direct",
      name: "Anthropic direct",
      instructions: "Follow the user's instructions.",
      maxRetries: 0,
      errorProcessorDefaults: false,
      model: this.mastraModel,
    });
  }

  private async generate(input: TextRequest, schema?: object): Promise<AiResult> {
    const start = performance.now();
    const modelSettings = {
      temperature: input.temperature,
      maxOutputTokens: input.maxOutputTokens,
    };
    const generate = () => schema
      ? this.#agent.generate(promptFor(input), {
          modelSettings,
          structuredOutput: { schema: schema as never },
        })
      : this.#agent.generate(promptFor(input), { modelSettings });
    const result = await (async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          return await generate();
        } catch (error) {
          if (!APICallError.isInstance(error) || error.statusCode === undefined ||
              !isRetryableStatus(error.statusCode) || attempt >= DEFAULT_RETRY_POLICY.maxAttempts) throw error;
          const retryAfter = parseRetryAfter(error.responseHeaders?.["retry-after"]);
          if (retryAfter !== null && retryAfter > DEFAULT_RETRY_POLICY.maxRetryAfterMs) throw error;
          const { promise, resolve } = Promise.withResolvers<void>();
          setTimeout(resolve, retryDelayMs(attempt, DEFAULT_RETRY_POLICY, Math.random, retryAfter));
          await promise;
        }
      }
    })().catch((error: unknown) => {
      if (APICallError.isInstance(error) && error.statusCode !== undefined) {
        const statusCode = error.statusCode;
        throw new AiProviderError(describeCompatibleApiFailure("anthropic", statusCode), {
          code: "upstream",
          provider: "anthropic",
          modelId: this.model,
          statusCode,
          isRetryable: isRetryableStatus(statusCode),
          responseBody: error.responseBody,
        });
      }
      throw error;
    });
    const analysis = schema ? JSON.stringify(result.object) : result.text?.trim();
    if (!analysis) throw new AiProviderError("Anthropic returned empty response", { code: "upstream", provider: "anthropic" });
    return {
      analysis,
      usage: {
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0,
        costUsd: 0,
        durationMs: Math.round(performance.now() - start),
        model: this.model,
      },
    };
  }

  generateText(input: TextRequest): Promise<AiResult> {
    return this.generate(input);
  }

  generateStructured<T>(input: StructuredRequest<T>): Promise<AiResult> {
    return this.generate(input, input.schema as object);
  }
}

/** DeepSeek through its OpenAI-compatible API at a fixed endpoint. */
export class DeepSeekProviderAdapter {
  readonly feature: AiFeature;
  readonly provider: AiProvider = "deepseek";
  readonly model: string;
  readonly mastraModel: BoundMastraModel;
  readonly #apiKey: string;
  readonly #endpoint = baseUrlFor("deepseek") ?? "https://api.deepseek.com";

  constructor(config: ProviderAdapterConfig & { apiKey: string }) {
    this.feature = config.feature;
    this.model = config.model;
    this.#apiKey = config.apiKey;
    this.mastraModel = getMastraModelId({
      provider: this.provider,
      model: this.model,
      apiKey: this.#apiKey,
    });
  }

  generateText(input: TextRequest): Promise<AiResult> {
    return runCompatibleText(input, this.model, this.#endpoint, this.#apiKey);
  }

  generateStructured<T>(input: StructuredRequest<T>): Promise<AiResult> {
    return runCompatibleStructured(input, this.model, this.#endpoint, this.#apiKey);
  }
}

type AnyProviderAdapter =
  | GeminiProviderAdapter
  | OpenAiProviderAdapter
  | AnthropicProviderAdapter
  | DeepSeekProviderAdapter
  | OpenAiCompatibleProviderAdapter
  | ChatGptSubscriptionAdapter;

export function resolvedAiFromAdapter(adapter: AnyProviderAdapter): ResolvedAi {
  const resolved: ResolvedAi = {
    feature: adapter.feature,
    provider: adapter.provider,
    model: adapter.model,
    generateText: adapter.generateText.bind(adapter),
    generateStructured: adapter.generateStructured.bind(adapter),
  };
  const modelAdapter: { readonly mastraModel: BoundMastraModel } = adapter;
  setResolvedAiInternals(resolved, { model: modelAdapter.mastraModel });
  return resolved;
}
