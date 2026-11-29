/**
 * Map RaceIQ app settings (provider + model name) to a Mastra model config.
 *
 * For `local` (LM Studio / Ollama) we instantiate the native OpenAI provider
 * with a custom baseURL and `.chat(id)`, which pins the transport to
 * `/v1/chat/completions` (not `/v1/responses`). This keeps tool calls on the
 * format LM Studio fully supports.
 *
 * Local thinking models (qwen3, deepseek-r1, gpt-oss, ...) stream their
 * chain-of-thought in a *separate* OpenAI SSE delta field,
 * `choices[0].delta.reasoning_content` (and `message.reasoning_content` for
 * non-streamed responses) — NOT inline `<think>` tags and NOT the standard
 * `reasoning` field. `@ai-sdk/openai` v4 has no mapping for `reasoning_content`,
 * so the provider silently discards it and no reasoning part ever reaches
 * Mastra or the tune chat's thinking block.
 *
 * We fix this at the transport with a custom `fetch` that rewrites the SSE
 * stream, splicing `reasoning_content` deltas into the normal `content` stream
 * wrapped in `<think>...</think>`. `extractReasoningMiddleware({ tagName:
 * "think" })` then turns that back into structured reasoning parts, restoring
 * the trace end-to-end. Cloud providers already emit reasoning parts natively,
 * so they never hit this path and are untouched.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type { FetchFunction } from "@ai-sdk/provider-utils";
import { APICallError, extractReasoningMiddleware, wrapLanguageModel, type LanguageModel } from "ai";
import type { MastraModelConfig } from "@mastra/core/llm";
import { anthropicCompatibleFetch, isAnthropicEndpoint, openAiCompatibleExtraHeaders } from "@raceiq/assistant/ai/openai-compatible-headers";
import { RESOLVED_AI_MODEL_CONTEXT_KEY } from "../ai/resolved-ai-internals";
import { AiProviderError } from "@raceiq/assistant/ai/provider-error";

export type BoundMastraModel = MastraModelConfig;

/**
 * DeepSeek defaults for every Mastra agent. DeepSeek reasons by default, which
 * spends the output budget and slows long prompts; RaceIQ never needs the visible
 * reasoning, so every agent switches it off unless a call overrides the option.
 */
export const DEEPSEEK_AGENT_DEFAULTS = {
  providerOptions: { deepseek: { thinking: { type: "disabled" } } },
} as const;

export function bindMastraModel(model: LanguageModel): BoundMastraModel {
  return model as unknown as BoundMastraModel;
}

const SSE_DATA_PREFIX = "data:";

/**
 * Rewrite a single line of an OpenAI SSE stream, converting
 * `delta.reasoning_content` into `<think>`-wrapped `delta.content`. `state.open`
 * tracks whether a `<think>` block is currently unterminated across lines so we
 * can emit matching open/close tags. Non-`data:` lines, `[DONE]`, and
 * unparseable payloads pass through untouched.
 */
function rewriteSseLine(line: string, state: { open: boolean }): string {
  const trimmed = line.trimStart();
  if (!trimmed.startsWith(SSE_DATA_PREFIX)) return line;

  const payload = trimmed.slice(SSE_DATA_PREFIX.length).trim();
  if (payload === "" || payload === "[DONE]") return line;

  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return line;
  }

  const choice = (json as { choices?: Array<Record<string, unknown>> })
    ?.choices?.[0];
  const delta = choice?.delta as
    | { reasoning_content?: unknown; content?: unknown }
    | undefined;
  if (!delta) return line;

  const hadReasoningField = "reasoning_content" in delta;
  const reasoning =
    typeof delta.reasoning_content === "string" ? delta.reasoning_content : "";
  const original = typeof delta.content === "string" ? delta.content : "";
  const finishing = choice?.finish_reason != null;

  // Nothing reasoning-related and no open block to close → leave as-is.
  if (reasoning === "" && !hadReasoningField && !state.open) return line;

  let out = "";
  if (reasoning !== "") {
    if (!state.open) {
      out += "<think>";
      state.open = true;
    }
    out += reasoning;
  }
  // Real answer text — or the terminal chunk — closes any open reasoning block.
  if (state.open && (original !== "" || finishing)) {
    out += "</think>";
    state.open = false;
  }
  out += original;

  if (hadReasoningField) delete delta.reasoning_content;
  if (out !== "") delta.content = out;

  // `payload` is the exact JSON substring of `line`, so a single replace keeps
  // the `data: ` framing and any surrounding whitespace intact.
  return line.replace(payload, JSON.stringify(json));
}

/**
 * Copy response headers minus framing headers that no longer match once we
 * replace the body: `content-length` (byte count changes) and
 * `content-encoding` (fetch already decoded the body, so re-advertising gzip
 * etc. would make the consumer try to inflate plain text). Dropping them lets
 * the runtime recompute length and treat the body as identity-encoded.
 */
function headersForRewrittenBody(source: Headers): Headers {
  const headers = new Headers(source);
  headers.delete("content-length");
  headers.delete("content-encoding");
  return headers;
}

/**
 * A `fetch` wrapper that transparently maps LM Studio / Ollama
 * `reasoning_content` into `<think>`-wrapped content for both streamed
 * (`text/event-stream`) and non-streamed (`application/json`) chat completions.
 * Anything else is returned unchanged.
 */
function reasoningContentToThinkFetch(baseFetch: FetchFunction): FetchFunction {
  return (async (input, init) => {
    const response = await baseFetch(input, init);
    const contentType = response.headers.get("content-type") ?? "";

    // Streamed responses: rewrite the SSE body chunk by chunk.
    if (response.body && contentType.includes("text/event-stream")) {
      const state = { open: false };
      const decoder = new TextDecoder();
      const encoder = new TextEncoder();
      let buffer = "";

      const rewriteBlock = (block: string): string =>
        block
          .split("\n")
          .map((l) => rewriteSseLine(l, state))
          .join("\n");

      const transform = new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          buffer += decoder.decode(chunk, { stream: true });
          // Only process whole lines; keep any trailing partial line buffered
          // so we never split an SSE JSON payload mid-way.
          const lastNewline = buffer.lastIndexOf("\n");
          if (lastNewline === -1) return;
          const ready = buffer.slice(0, lastNewline + 1);
          buffer = buffer.slice(lastNewline + 1);
          controller.enqueue(encoder.encode(rewriteBlock(ready)));
        },
        flush(controller) {
          buffer += decoder.decode();
          if (buffer !== "") {
            controller.enqueue(encoder.encode(rewriteBlock(buffer)));
          }
        },
      });

      return new Response(response.body.pipeThrough(transform), {
        status: response.status,
        statusText: response.statusText,
        headers: headersForRewrittenBody(response.headers),
      });
    }

    // Non-streamed responses: splice `message.reasoning_content` into content.
    if (contentType.includes("application/json")) {
      const raw = await response.text();
      let json: unknown;
      try {
        json = JSON.parse(raw);
      } catch {
        return new Response(raw, {
          status: response.status,
          statusText: response.statusText,
          headers: headersForRewrittenBody(response.headers),
        });
      }
      const message = (json as { choices?: Array<{ message?: unknown }> })
        ?.choices?.[0]?.message as
        | { reasoning_content?: unknown; content?: unknown }
        | undefined;
      if (message && typeof message.reasoning_content === "string") {
        const reasoning = message.reasoning_content;
        const content =
          typeof message.content === "string" ? message.content : "";
        if (reasoning !== "") {
          message.content = `<think>${reasoning}</think>${content}`;
        }
        delete message.reasoning_content;
      }
      return new Response(JSON.stringify(json), {
        status: response.status,
        statusText: response.statusText,
        headers: headersForRewrittenBody(response.headers),
      });
    }

    return response;
  }) as FetchFunction;
}
export type MastraRequestContext = {
  get(key: string): unknown;
};
function requestContextValue(
  requestContext: MastraRequestContext | undefined,
): unknown {
  if (!requestContext) return undefined;
  if (typeof requestContext.get === "function") {
    return requestContext.get(RESOLVED_AI_MODEL_CONTEXT_KEY);
  }
  return (requestContext as unknown as Record<string, unknown>)[RESOLVED_AI_MODEL_CONTEXT_KEY];
}
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object") return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function providerConfigFromRequestContext(
  requestContext: MastraRequestContext | undefined,
): MastraProviderConfig | undefined {
  const value = requestContextValue(requestContext);
  if (!isPlainRecord(value) || "apiKey" in value) return undefined;
  const { provider, model, localEndpoint } = value;
  if (typeof provider !== "string" || provider.trim() === "") return undefined;
  if (typeof model !== "string" || model.trim() === "") return undefined;
  if (localEndpoint !== undefined &&
      (typeof localEndpoint !== "string" || localEndpoint.trim() === "")) return undefined;
  return {
    provider,
    model,
    ...(localEndpoint === undefined ? {} : { localEndpoint }),
  };
}

/** Return the provider-bound model attached to this request, if present. */
export function modelFromRequestContext(
  requestContext: MastraRequestContext | undefined,
): BoundMastraModel | undefined {
  const model = requestContextValue(requestContext);
  if (typeof model === "string") return model;
  if (model && typeof model === "object"
      && (("doGenerate" in model && typeof model.doGenerate === "function")
        || ("id" in model && typeof model.id === "string"))) {
    return model as BoundMastraModel;
  }
  const config = providerConfigFromRequestContext(requestContext);
  if (!config) return undefined;
  return getMastraModelId(config);
}


export type MastraProviderConfig = {
  provider: string;
  model: string;
  localEndpoint?: string;
  apiKey?: string;
};

export function getMastraModelId(config: MastraProviderConfig): BoundMastraModel;
export function getMastraModelId(provider: string, model: string, localEndpoint?: string): BoundMastraModel;
export function getMastraModelId(
  providerOrConfig: string | MastraProviderConfig,
  legacyModel?: string,
  legacyLocalEndpoint?: string,
): BoundMastraModel {
  const config = typeof providerOrConfig === "string"
    ? { provider: providerOrConfig, model: legacyModel ?? "", localEndpoint: legacyLocalEndpoint }
    : providerOrConfig;
  const { provider, model, localEndpoint, apiKey } = config;
  if (["gemini", "openai", "anthropic", "deepseek"].includes(provider) && !apiKey) {
    throw new AiProviderError(`${provider} API key not set. Configure it in Settings.`, {
      code: "missing-api-key",
      provider,
    });
  }
  switch (provider) {
    case "gemini": {
      const id = model || "gemini-flash-latest";
      return bindMastraModel(createGoogleGenerativeAI({ apiKey: apiKey! })(id));
    }
    case "openai": {
      const id = model || "gpt-4o-mini";
      const unsupportedReasoning = (detail: string, statusCode?: number) =>
        new AiProviderError(`${detail} Choose another Reasoning level in Settings and retry.`, {
          code: "unsupported-operation",
          provider: "openai",
          modelId: id,
          statusCode,
        });
      const checkReasoning = (
        effort: unknown,
        warnings: ReadonlyArray<{ type: string; feature?: string; details?: string }>,
      ) => {
        if (typeof effort !== "string" || effort === "medium") return;
        const warning = warnings.find(({ type, feature }) => type === "unsupported" && feature === "reasoningEffort");
        if (warning) throw unsupportedReasoning(warning.details ?? `Unsupported reasoning level "${effort}".`);
      };
      const handleError = (error: unknown): never => {
        if (APICallError.isInstance(error) && (error.statusCode === 400 || error.statusCode === 422)) {
          const param = (error.data as { error?: { param?: string } } | undefined)?.error?.param;
          if (/reasoning/i.test(`${param ?? ""} ${error.message}`)) {
            throw unsupportedReasoning(error.message, error.statusCode);
          }
        }
        throw error;
      };
      return bindMastraModel(wrapLanguageModel({
        model: createOpenAI({ apiKey, baseURL: "https://api.openai.com/v1" }).responses(id),
        middleware: {
          specificationVersion: "v4",
          transformParams: async ({ params }) => ({
            ...params,
            providerOptions: {
              ...params.providerOptions,
              openai: { ...params.providerOptions?.openai, store: false },
            },
          }),
          wrapGenerate: async ({ doGenerate, params }) => {
            const result = await Promise.resolve(doGenerate()).catch(handleError);
            checkReasoning(params.providerOptions?.openai?.reasoningEffort, result.warnings);
            return result;
          },
          wrapStream: async ({ doStream, params }) => {
            const result = await Promise.resolve(doStream()).catch(handleError);
            return {
              ...result,
              stream: result.stream.pipeThrough(new TransformStream({
                transform(part, controller) {
                  if (part.type === "stream-start") {
                    checkReasoning(params.providerOptions?.openai?.reasoningEffort, part.warnings);
                  }
                  controller.enqueue(part);
                },
              })),
            };
          },
        },
      }));
    }
    case "anthropic":
      return bindMastraModel(createAnthropic({ apiKey, baseURL: "https://api.anthropic.com/v1" })(model || "claude-haiku-5-5"));
    case "deepseek": {
      if (!model.trim()) {
        throw new AiProviderError("No DeepSeek model selected. Choose one in Settings.", {
          code: "missing-model",
          provider: "deepseek",
        });
      }
      const id = `deepseek/${model}` as const;
      return { id, apiKey: apiKey! };
    }
    case "openai-compatible": {
      const baseURL = localEndpoint ?? "http://localhost:1234/v1";
      const key = apiKey;
      const openai = createOpenAI({
        baseURL,
        apiKey: key || "local",
        headers: openAiCompatibleExtraHeaders(baseURL, key),
        // Ollama thinking models emit; see the file header for the full chain.
        fetch: reasoningContentToThinkFetch((isAnthropicEndpoint(baseURL) ? anthropicCompatibleFetch() : globalThis.fetch) as FetchFunction),
      });
      // `openai(id)` targets `/v1/responses` in @ai-sdk/openai v3+. LM Studio
      // only fully implements `/v1/chat/completions`, so pick that transport
      // explicitly via `.chat(id)`.
      const base = openai.chat(model || "local-model");
      // The custom fetch above re-wraps `reasoning_content` as `<think>` tags;
      // this middleware parses those (plus any genuinely inlined `<think>`
      // tags) back into structured reasoning parts. `startWithReasoning` stays
      // false — the middleware only extracts content actually wrapped in tags.
      return bindMastraModel(wrapLanguageModel({
        model: base,
        middleware: extractReasoningMiddleware({ tagName: "think" }),
      }));
    }
    default:
      throw new AiProviderError(`Unsupported AI provider: ${provider}`, {
        code: "unsupported-provider",
        provider,
      });
  }
}
