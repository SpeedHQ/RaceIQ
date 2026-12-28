/**
 * AI provider abstraction — supports Claude CLI and Gemini API.
 */

import { AI_PROVIDERS } from "./ai-features";

import { extractJson } from "./extract-json";
import { logLlmEvent } from "./diagnostic-logging";
import { AiProviderError } from "./provider-error";
import { buildGoogleThinkingProviderOptions } from "./google-provider-options";
import { ANTHROPIC_OPENAI_BASE_URL, deepseekCompatibleBody, isAnthropicEndpoint, openAiCompatibleAuthHeaders } from "./openai-compatible-headers";
import { defaultReasoningEffortFor, describeCompatibleApiFailure, isDeepSeekEndpoint, mapDeepSeekModels, responseFormatFor } from "./provider-capabilities";
import { baseUrlFor } from "./provider-endpoints";
import { fetchWithResilience } from "./provider-resilience";
// Resilience primitives travel with the provider module so callers and tests
// import one entry point per package boundary.
export {
  DEFAULT_RETRY_POLICY,
  fetchWithResilience,
  parseRetryAfter,
  providerCircuitSnapshot,
  resetProviderCircuits,
  retryDelayMs,
  type RetryPolicy,
} from "./provider-resilience";

export interface AiResult {
  analysis: string;
  usage: {
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    durationMs: number;
    model: string;
  };
}

export type { AiProvider } from "./ai-features";

const PROVIDERS = Object.entries(AI_PROVIDERS).map(([id, { name }]) => ({ id, name }));

export function getProviders() {
  return PROVIDERS;
}

type ModelListResult = {
  models: { id: string; name: string; contextLength?: number }[];
  error: string | null;
};



async function modelListFailure(res: Response, provider: string): Promise<ModelListResult> {
  const body = await res.text().catch(() => "");
  const message = `${provider} models request failed (${res.status} ${res.statusText})${body ? `: ${body.slice(0, 240)}` : ""}`;
  console.warn(`[AI] ${message}`);
  return { models: [], error: message };
}

/** Fetch available Gemini models from the API. Filters to generateContent-capable models. */
export async function getGeminiModelsDetailed(apiKey: string): Promise<ModelListResult> {
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`;
    console.info(`[AI] GET ${url}`);
    // A settings-panel probe must never hang the picker; same 5s bound the other
    // model lists already use.
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) {
      return modelListFailure(res, "Gemini");
    }
    console.info(`[AI] ${res.status} ${res.statusText} ${url}`);
    const data = await res.json() as any;
    const models = (data.models ?? [])
      .filter((m: any) => m.supportedGenerationMethods?.includes("generateContent"))
      .map((m: any) => ({
        id: m.name.replace("models/", ""),
        name: m.displayName ?? m.name.replace("models/", ""),
      }))
      .sort((a: any, b: any) => a.name.localeCompare(b.name));
    return { models, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[AI] Gemini models list request errored:", message);
    return { models: [], error: message };
  }
}


type GeminiRequestOptions = {
  prompt: string;
  apiKey: string;
  model?: string;
  schema?: object;
  temperature?: number;
  maxOutputTokens?: number;
  thinkingBudget?: number | null;
};

export async function runGeminiRequest(options: GeminiRequestOptions): Promise<AiResult> {
  const model = options.model || "gemini-flash-latest";
  const diagnostic = { provider: "gemini", model, operation: "generateContent", request: { prompt: options.prompt, schema: options.schema, temperature: options.temperature, maxOutputTokens: options.maxOutputTokens, thinkingBudget: options.thinkingBudget } };
  logLlmEvent("llm-request", diagnostic);
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${options.apiKey}`;
    const generationConfig: Record<string, unknown> = {
      temperature: options.temperature ?? 0.3,
    };
    if (options.maxOutputTokens != null) generationConfig.maxOutputTokens = options.maxOutputTokens;
    Object.assign(generationConfig, buildGoogleThinkingProviderOptions(model, options.thinkingBudget ?? null));
    if (options.schema) {
      generationConfig.responseMimeType = "application/json";
      generationConfig.responseSchema = options.schema;
    }

    const payload = JSON.stringify({
      contents: [{ parts: [{ text: options.prompt }] }],
      generationConfig,
    });
    const start = performance.now();
    const res = await fetchWithResilience({
      provider: "gemini",
      modelId: model,
      send: (signal) =>
        fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: payload,
          signal,
        }),
    });
    const durationMs = Math.round(performance.now() - start);

    if (!res.ok) {
      const errBody = await res.text();
      console.error("[AI] Gemini API error:", res.status, errBody);
      throw new AiProviderError(
        res.status === 401 || res.status === 403
          ? "Invalid Gemini API key. Check your key in Settings."
          : `Gemini API error: ${res.status}`,
        {
          code: "upstream",
          provider: "gemini",
          modelId: model,
          statusCode: res.status,
          isRetryable: res.status >= 500,
          responseBody: errBody,
        },
      );
    }

    const data = await res.json() as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    if (!text.trim()) throw new Error("Gemini returned empty response");
    logLlmEvent("llm-response", { ...diagnostic, response: data });
    const analysis = options.schema ? extractJson(text) : text.trim();
    const usage = data.usageMetadata ?? {};
    return {
      analysis,
      usage: {
        inputTokens: usage.promptTokenCount ?? 0,
        outputTokens: usage.candidatesTokenCount ?? 0,
        costUsd: 0,
        durationMs,
        model,
      },
    };
  } catch (error) {
    logLlmEvent("llm-error", { ...diagnostic, error });
    throw error;
  }
}

type OpenAiRequestOptions = {
  prompt: string;
  apiKey?: string;
  endpoint?: string;
  model?: string;
  schema?: object;
  schemaName?: string;
  temperature?: number;
  maxOutputTokens?: number;
};

/** Run a request against OpenAI or an OpenAI-compatible endpoint. */
export async function runOpenAiCompatible(options: OpenAiRequestOptions): Promise<AiResult> {
  const model = options.model || "gpt-4o-mini";
  const endpoint = (options.endpoint || "https://api.openai.com/v1").replace(/\/+$/, "");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const providerLabel = endpoint === "https://api.openai.com/v1" ? "openai"
    : isAnthropicEndpoint(endpoint) ? "anthropic"
      : isDeepSeekEndpoint(endpoint) ? "deepseek"
        : "openai-compatible";
  const diagnostic = { provider: providerLabel, model, operation: "chat.completions", request: { prompt: options.prompt, schema: options.schema, schemaName: options.schemaName, temperature: options.temperature, maxOutputTokens: options.maxOutputTokens } };
  logLlmEvent("llm-request", diagnostic);
  try {
    Object.assign(headers, openAiCompatibleAuthHeaders(endpoint, options.apiKey));
    const body: Record<string, unknown> = {
      model,
      messages: [{ role: "user", content: options.prompt }],
    };
    // Current Claude models reject `temperature` on the compatibility API.
    if (!isAnthropicEndpoint(endpoint)) body.temperature = options.temperature ?? 0.3;
    // Anthropic's compatibility layer maps reasoning_effort to extended thinking, so leave it unset there.
    // DeepSeek's own body rules (thinking off, no reasoning_effort) live in one
    // place and are shared with the SDK transport; see deepseekCompatibleBody.
    if (isDeepSeekEndpoint(endpoint)) {
      deepseekCompatibleBody(body);
    } else {
      const reasoningEffort = defaultReasoningEffortFor(endpoint);
      if (reasoningEffort) body.reasoning_effort = reasoningEffort;
    }
    if (options.maxOutputTokens != null) body.max_tokens = options.maxOutputTokens;
    if (options.schema) {
      if (responseFormatFor(endpoint) === "json_object") {
        // DeepSeek rejects json_schema; it only offers json_object, so the schema
        // has to travel in the prompt.
        body.response_format = { type: "json_object" };
        body.messages = [{
          role: "user",
          content: `${options.prompt}\n\nRespond with a single JSON object that matches this JSON schema:\n${JSON.stringify(options.schema)}`,
        }];
      } else {
        body.response_format = {
          type: "json_schema",
          json_schema: { name: options.schemaName || "lap_analysis", strict: true, schema: options.schema },
        };
      }
    }

    // Serialise once: retries reuse the same bytes, and a retry must send the
    // identical body the user's prompt produced.
    const payload = JSON.stringify(body);
    const start = performance.now();
    const res = await fetchWithResilience({
      provider: providerLabel,
      modelId: model,
      send: (signal) =>
        fetch(`${endpoint}/chat/completions`, {
          method: "POST",
          headers,
          body: payload,
          signal,
        }),
    });
    const durationMs = Math.round(performance.now() - start);

    if (!res.ok) {
      const errBody = await res.text();
      console.error("[AI] OpenAI-compatible API error:", res.status, errBody);
      throw new AiProviderError(
        describeCompatibleApiFailure(providerLabel, res.status),
        {
          code: "upstream",
          provider: providerLabel,
          modelId: model,
          statusCode: res.status,
          // 429 means "slow down", not "give up": the caller may retry the same request.
          isRetryable: res.status >= 500 || res.status === 429,
          responseBody: errBody,
        },
      );
    }

    const data = await res.json() as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const text = data.choices?.[0]?.message?.content ?? "";
    if (!text.trim()) throw new Error("OpenAI returned empty response");
    const analysis = options.schema ? extractJson(text) : text.trim();
    const usage = data.usage ?? {};
    logLlmEvent("llm-response", { ...diagnostic, response: data });
    return {
      analysis,
      usage: {
        inputTokens: usage.prompt_tokens ?? 0,
        outputTokens: usage.completion_tokens ?? 0,
        costUsd: 0,
        durationMs,
        model,
      },
    };
  } catch (error) {
    logLlmEvent("llm-error", { ...diagnostic, error });
    throw error;
  }
}


/** Fetch models available to an OpenAI API key. */
export async function getOpenAiModelsDetailed(apiKey: string): Promise<ModelListResult> {
  try {
    const url = "https://api.openai.com/v1/models";
    console.info(`[AI] GET ${url}`);
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    console.info(`[AI] ${res.status} ${res.statusText} ${url}`);
    if (!res.ok) {
      return modelListFailure(res, "OpenAI");
    }
    const data = await res.json() as { data?: Array<{ id?: unknown }> };
    const models = (data.data ?? [])
      .filter((model): model is { id: string } =>
        typeof model.id === "string"
        && /^gpt-(?:[6-9]|[1-9]\d+)(?=$|[.-])/.test(model.id)
        && !/-(?:audio|realtime|image|video|tts|transcribe|embedding|moderation|codex|search)(?:-|$)/.test(model.id))
      .map(({ id }) => ({ id, name: id }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { models, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[AI] OpenAI models list request errored:", message);
    return { models: [], error: message };
  }
}

/** Fetch Claude models available to an Anthropic API key. */
export async function getAnthropicModelsDetailed(apiKey: string): Promise<ModelListResult> {
  try {
    const url = `${ANTHROPIC_OPENAI_BASE_URL}/models?limit=1000`;
    console.info(`[AI] GET ${url}`);
    const res = await fetch(url, {
      headers: openAiCompatibleAuthHeaders(ANTHROPIC_OPENAI_BASE_URL, apiKey),
      signal: AbortSignal.timeout(5000),
    });
    console.info(`[AI] ${res.status} ${res.statusText} ${url}`);
    if (!res.ok) {
      return modelListFailure(res, "Anthropic");
    }
    const data = await res.json() as { data?: Array<{ id?: unknown; display_name?: unknown }> };
    // Anthropic lists newest first; keep that order so current models sit at the top.
    const models = (data.data ?? [])
      .filter((model): model is { id: string; display_name?: unknown } => typeof model.id === "string" && model.id.length > 0)
      .map(({ id, display_name }) => ({ id, name: typeof display_name === "string" && display_name ? display_name : id }));
    return { models, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn("[AI] Anthropic models list request errored:", message);
    return { models: [], error: message };
  }
}

/** Extract configured runtime context lengths from LM Studio model metadata. */
export function extractLmStudioContextLengths(data: unknown): Map<string, number> {
  const map = new Map<string, number>();
  const models = (data as { models?: unknown[]; data?: unknown[] } | null)?.models
    ?? (data as { data?: unknown[] } | null)?.data
    ?? [];
  for (const raw of models) {
    if (!raw || typeof raw !== "object") continue;
    const model = raw as {
      id?: unknown;
      key?: unknown;
      loaded_context_length?: unknown;
      loaded_instances?: Array<{ id?: unknown; config?: { context_length?: unknown } }>;
    };
    const id = typeof model.key === "string" ? model.key : model.id;
    if (typeof id !== "string") continue;
    const loaded = model.loaded_instances?.find((instance) => instance.id === id) ?? model.loaded_instances?.[0];
    const ctx = loaded?.config?.context_length ?? model.loaded_context_length;
    if (typeof ctx === "number" && ctx > 0) map.set(id, ctx);
  }
  return map;
}

/** Fetch configured runtime context lengths from LM Studio's native API. */
async function getLmStudioContextLengths(endpoint: string, apiKey?: string): Promise<Map<string, number>> {
  const base = endpoint.replace(/\/+$/, "").replace(/\/v1$/, "");
  const headers: Record<string, string> = {};
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  for (const path of ["/api/v1/models", "/api/v0/models"]) {
    try {
      const res = await fetch(`${base}${path}`, { headers, signal: AbortSignal.timeout(3000) });
      if (!res.ok) continue;
      return extractLmStudioContextLengths(await res.json());
    } catch {
      // Try legacy endpoint, then omit context lengths if both are unavailable.
    }
  }
  return new Map();
}

/** Fetch available models from an OpenAI-compatible local endpoint (LM Studio, Ollama, etc.). */
export async function getOpenAiCompatibleModelsDetailed(endpoint: string, apiKey?: string): Promise<ModelListResult> {
  try {
    const anthropic = isAnthropicEndpoint(endpoint);
    // Anthropic paginates /v1/models (default 20); ask for everything in one page.
    const url = `${endpoint.replace(/\/+$/, "")}/models${anthropic ? "?limit=1000" : ""}`;
    console.info(`[AI] GET ${url}`);
    const headers = openAiCompatibleAuthHeaders(endpoint, apiKey);
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(3000) });
    console.info(`[AI] ${res.status} ${res.statusText} ${url}`);
    if (!res.ok) {
      return modelListFailure(res, "OpenAI-compatible");
    }
    const data = await res.json() as any;
    const contextByModel = anthropic ? new Map<string, number>() : await getLmStudioContextLengths(endpoint, apiKey);
    const seen = new Set<string>();
    return {
      models: (data.data ?? []).flatMap((m: { id?: unknown; task?: unknown; quant?: unknown }) => {
        // Unsloth Studio lists non-chat models with a `task`, and bare ids beside a `quant` that chat requests must pin as `id:quant`.
        if (typeof m.id !== "string" || (typeof m.task === "string" && m.task !== "text-generation")) return [];
        const id = typeof m.quant === "string" && m.quant && !m.id.includes(":") ? `${m.id}:${m.quant}` : m.id;
        // Unsloth Studio can list one model once per slot.
        if (seen.has(id)) return [];
        seen.add(id);
        return [{ id, name: id, contextLength: contextByModel.get(m.id) }];
      }),
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AI] OpenAI-compatible models list request errored:", message);
    return { models: [], error: message };
  }
}

/**
 * Fetch DeepSeek's model catalogue.
 *
 * DeepSeek exposes the standard `GET /models` list, so the picker does not have
 * to hardcode ids that drift as the platform rotates versions.
 */
export async function getDeepSeekModelsDetailed(apiKey: string): Promise<ModelListResult> {
  const base = baseUrlFor("deepseek") ?? "https://api.deepseek.com";
  const url = `${base.replace(/\/+$/, "")}/models`;
  try {
    console.info(`[AI] GET ${url}`);
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5000),
    });
    console.info(`[AI] ${res.status} ${res.statusText} ${url}`);
    if (!res.ok) {
      return { models: [], error: `DeepSeek models request failed (${res.status} ${res.statusText})` };
    }
    // DeepSeek documents a 1M context window for both current models.
    const models = mapDeepSeekModels(await res.json()).map((m) => ({ ...m, contextLength: 1_000_000 }));
    return { models, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[AI] DeepSeek models request errored:", message);
    return { models: [], error: message };
  }
}
