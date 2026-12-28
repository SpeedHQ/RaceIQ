/**
 * Request headers for OpenAI-compatible endpoints.
 *
 * Anthropic's OpenAI-compatible API (https://api.anthropic.com/v1) rejects
 * requests without `x-api-key`, so for that host we also send `x-api-key` and
 * `anthropic-version` alongside the usual `Authorization: Bearer`. OpenCode
 * (https://opencode.ai) also gets a session ID. All other endpoints get
 * exactly the bearer header.
 */

export const ANTHROPIC_VERSION = "2023-06-01";
/** Anthropic's OpenAI-compatible base URL, used by the Claude (Anthropic) provider. */
export const ANTHROPIC_OPENAI_BASE_URL = "https://api.anthropic.com/v1";

// OpenCode Go rejects requests without a session ID; it only guides routing and prompt-cache reuse.
const OPENCODE_SESSION_ID = `ses_${crypto.randomUUID()}`;

export function isAnthropicEndpoint(endpoint: string | undefined): boolean {
  return URL.parse(endpoint ?? "")?.hostname === "api.anthropic.com";
}

/** Provider-specific headers beyond `Authorization`, for SDK clients that set the bearer themselves. */
export function openAiCompatibleExtraHeaders(endpoint: string | undefined, apiKey?: string): Record<string, string> {
  if (!apiKey) return {};
  if (URL.parse(endpoint ?? "")?.hostname === "opencode.ai") return { "x-opencode-session": OPENCODE_SESSION_ID };
  if (isAnthropicEndpoint(endpoint)) return { "x-api-key": apiKey, "anthropic-version": ANTHROPIC_VERSION };
  return {};
}

/** Auth headers for a raw fetch to an OpenAI-compatible endpoint. */
export function openAiCompatibleAuthHeaders(endpoint: string | undefined, apiKey?: string): Record<string, string> {
  if (!apiKey) return {};
  return { Authorization: `Bearer ${apiKey}`, ...openAiCompatibleExtraHeaders(endpoint, apiKey) };
}

/** Request body keys current Claude models reject on the OpenAI-compatible API. */
const ANTHROPIC_UNSUPPORTED_BODY_KEYS = ["temperature", "top_p"];

/**
 * Rewrite a DeepSeek request body into the shape its API accepts.
 *
 * Two provider facts drive this:
 * - DeepSeek defaults to thinking mode, and on a long comparison prompt the
 *   reasoning stream eats the output budget until the answer is truncated
 *   (`finish_reason: "length"`). Structured-output callers do not need the
 *   visible reasoning, so switch it off and leave the budget to the answer.
 * - DeepSeek rejects `response_format: json_schema` ("This response_format type
 *   is unavailable now") and only offers `json_object`; the schema has to travel
 *   in the prompt. Only the raw-fetch transport (`runOpenAiCompatible`) runs this
 *   rewrite. Mastra's SDK transport resolves DeepSeek to the native
 *   `deepseek/<model>` provider without wrapping fetch, so SDK requests never
 *   reach here; callers that already put the schema in the prompt keep working.
 */
export function deepseekCompatibleBody(body: Record<string, unknown>): Record<string, unknown> {
  body.thinking = { type: "disabled" };
  delete body.reasoning_effort;
  const responseFormat = body.response_format as
    | { type?: unknown; json_schema?: { schema?: unknown } }
    | undefined;
  if (responseFormat?.type === "json_schema") {
    const schema = responseFormat.json_schema?.schema;
    body.response_format = { type: "json_object" };
    // Downgrading alone would leave the request unconstrained, so move the
    // schema into the prompt for callers that relied on the native field.
    if (schema) {
      const instruction = `Respond with a single JSON object that matches this JSON schema:\n${JSON.stringify(schema)}`;
      const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
      const system = messages.find((message) => message.role === "system");
      if (system && typeof system.content === "string") system.content = `${system.content}\n\n${instruction}`;
      else messages.unshift({ role: "system", content: instruction });
      body.messages = messages;
    }
  }
  return body;
}

/** Wraps fetch so SDK requests to Anthropic drop body keys Claude rejects. */
export function anthropicCompatibleFetch(baseFetch: typeof fetch = globalThis.fetch): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init && typeof init.body === "string") {
      try {
        const body = JSON.parse(init.body) as Record<string, unknown>;
        if (ANTHROPIC_UNSUPPORTED_BODY_KEYS.some((key) => key in body)) {
          for (const key of ANTHROPIC_UNSUPPORTED_BODY_KEYS) delete body[key];
          init = { ...init, body: JSON.stringify(body) };
        }
      } catch {
        // Not JSON; send unchanged.
      }
    }
    return baseFetch(input, init);
  }) as typeof fetch;
}
