import type { FetchFunction } from "@ai-sdk/provider-utils";
import {
  normalizeLocalEndpoint,
  selectionApplies,
  type LocalReasoningOption,
  type LocalReasoningSelection,
} from "@raceiq/shared/integrations/ai/local-reasoning";
import { APICallError, type LanguageModelMiddleware } from "ai";
import { LOCAL_CHAT_MAX_OUTPUT_TOKENS } from "./chat-stream-options";
import { fetchLmStudioMetadata, LM_STUDIO_REASONING_WIRE, lookupLocalReasoning, type LmStudioReasoningWire } from "./lm-studio-metadata";
import { openAiCompatibleAuthHeaders } from "./openai-compatible-headers";
import { AiProviderError } from "./provider-error";

/** Room for a chat model that thinks before it answers. */
const LOCAL_THINKING_MAX_OUTPUT_TOKENS = 8192;
const THINKING_MIN_CONTEXT_TOKENS = 16_384;
const CHECK_TIMEOUT_MS = 120_000;
const MAX_SERVER_MESSAGE_LENGTH = 300;
const OPTION_NAMES: Record<LocalReasoningOption, string> = { on: "On", off: "Off" };

/** How RaceIQ treats `reasoning_effort` in requests to one local model. */
export type LocalReasoningPolicy =
  | { kind: "unchanged" }
  | { kind: "omit"; extraOutput: boolean }
  | { kind: "set"; option: LocalReasoningOption; value: string; extraOutput: boolean };

function reasoningError(problem: string, option: LocalReasoningOption, modelId: string, statusCode?: number): AiProviderError {
  return new AiProviderError(`${problem} Thinking: ${OPTION_NAMES[option]}. Choose Model default in Settings → AI and retry.`, {
    code: "unsupported-operation",
    provider: "openai-compatible",
    modelId,
    statusCode,
  });
}

export async function resolveLocalReasoningPolicy({ selection, endpoint, apiKey, model, wire = LM_STUDIO_REASONING_WIRE }: {
  selection: LocalReasoningSelection | null | undefined;
  endpoint: string;
  apiKey: string | undefined;
  model: string;
  wire?: LmStudioReasoningWire;
}): Promise<LocalReasoningPolicy> {
  const { reasoning, contextLength = 0 } = await lookupLocalReasoning(endpoint, apiKey, model);
  const hasRoom = contextLength >= THINKING_MIN_CONTEXT_TOKENS;
  if (!selectionApplies(selection, endpoint, model)) {
    return reasoning ? { kind: "omit", extraOutput: hasRoom && reasoning.default !== "off" } : { kind: "unchanged" };
  }
  const { option } = selection;
  const value = wire[option];
  // Undefined metadata means no answer; the choice was checked on this server and model, so it is still sent.
  const offered = reasoning === undefined || (reasoning?.allowedOptions.includes(option) ?? false);
  if (value === null || !offered) throw reasoningError("This model no longer offers", option, model);
  return { kind: "set", option, value, extraOutput: hasRoom && option === "on" };
}

/** Requests without `reasoning_effort`, such as titles and the structuring pass, are sent as they are. */
export function reasoningPolicyFetch(baseFetch: FetchFunction, policy: LocalReasoningPolicy): FetchFunction {
  if (policy.kind === "unchanged") return baseFetch;
  return (async (input, init) => {
    if (typeof init?.body !== "string") return baseFetch(input, init);
    const body = JSON.parse(init.body) as Record<string, unknown>;
    if (!("reasoning_effort" in body)) return baseFetch(input, init);
    if (policy.kind === "set") body.reasoning_effort = policy.value;
    else delete body.reasoning_effort;
    return baseFetch(input, { ...init, body: JSON.stringify(body) });
  }) as FetchFunction;
}

export function reasoningPolicyMiddleware(policy: LocalReasoningPolicy, modelId: string): LanguageModelMiddleware[] {
  if (policy.kind === "unchanged") return [];
  const handleError = (error: unknown): never => {
    if (policy.kind === "set" && APICallError.isInstance(error)
      && (error.statusCode === 400 || error.statusCode === 422)
      && /reasoning/i.test(`${error.message} ${error.responseBody ?? ""}`)) {
      throw reasoningError("LM Studio rejected", policy.option, modelId, error.statusCode);
    }
    throw error;
  };
  return [{
    specificationVersion: "v4",
    transformParams: async ({ params }) =>
      policy.extraOutput
        && params.maxOutputTokens === LOCAL_CHAT_MAX_OUTPUT_TOKENS
        && params.providerOptions?.openai?.reasoningEffort !== undefined
        ? { ...params, maxOutputTokens: LOCAL_THINKING_MAX_OUTPUT_TOKENS }
        : params,
    wrapGenerate: async ({ doGenerate }) => Promise.resolve(doGenerate()).catch(handleError),
    wrapStream: async ({ doStream }) => Promise.resolve(doStream()).catch(handleError),
  }];
}

type ReasoningCheckOutcome =
  | { endpoint: string; model: string; option: LocalReasoningOption; result: "applied" | "ignored" | "rejected"; message: string | null }
  | { code: ReasoningCheckErrorCode; error: string };
type ReasoningCheckErrorCode =
  | "reasoning_not_advertised"
  | "reasoning_not_available"
  | "server_error"
  | "server_unreachable"
  | "check_timeout";

const CHECK_ERRORS: Record<ReasoningCheckErrorCode, string> = {
  reasoning_not_advertised: "This model does not offer this thinking option.",
  reasoning_not_available: "RaceIQ has not confirmed that LM Studio applies this thinking option.",
  server_error: "The server did not complete the check.",
  server_unreachable: "Could not reach the server.",
  check_timeout: "The server did not answer in time.",
};

const checkFailure = (code: ReasoningCheckErrorCode) => ({ code, error: CHECK_ERRORS[code] });

const verifiedSelections = new Set<string>();
const verifiedKey = ({ endpoint, model, option }: LocalReasoningSelection) =>
  JSON.stringify([normalizeLocalEndpoint(endpoint), model, option]);

/** Whether a check in this server process showed that the server applies this choice. */
export function isReasoningVerified(selection: LocalReasoningSelection): boolean {
  return verifiedSelections.has(verifiedKey(selection));
}

type CheckCompletion = {
  choices?: Array<{ message?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown } }>;
  usage?: { completion_tokens_details?: { reasoning_tokens?: unknown } };
};

const hasText = (value: unknown) => typeof value === "string" && value.trim() !== "";

/** An empty `<think>` block is how some templates mark thinking as switched off. */
function hasInlineThought(content: unknown): boolean {
  return typeof content === "string" && hasText(content.match(/<think>([\s\S]*?)(?:<\/think>|$)/i)?.[1]);
}

function hasThought({ choices, usage }: CheckCompletion): boolean {
  const { content, reasoning, reasoning_content } = choices?.[0]?.message ?? {};
  return [reasoning, reasoning_content].some(hasText)
    || hasInlineThought(content)
    || Number(usage?.completion_tokens_details?.reasoning_tokens) > 0;
}

/** Servers answer `{ error: { message } }`, `{ error }`, `{ message }` or plain text. */
function errorBodyMessage(text: string): unknown {
  try {
    const { error, message } = JSON.parse(text) as { error?: { message?: unknown } | string; message?: unknown };
    return typeof error === "object" ? error.message : error ?? message;
  } catch {
    return text;
  }
}

function serverMessage(text: string): string | null {
  const message = errorBodyMessage(text);
  return typeof message === "string" && message.trim() ? message.trim().slice(0, MAX_SERVER_MESSAGE_LENGTH) : null;
}

function parseCompletion(text: string): CheckCompletion | null {
  try {
    const body = JSON.parse(text) as CheckCompletion | null;
    return body?.choices?.[0]?.message ? body : null;
  } catch {
    return null;
  }
}

/** Ask the driver's own server one short question and look for the option's effect in the answer. */
export async function checkLmStudioReasoning({ endpoint, apiKey, model, option, signal, wire = LM_STUDIO_REASONING_WIRE, timeoutMs = CHECK_TIMEOUT_MS }: {
  endpoint: string;
  apiKey: string | undefined;
  model: string;
  option: LocalReasoningOption;
  signal?: AbortSignal;
  wire?: LmStudioReasoningWire;
  timeoutMs?: number;
}): Promise<ReasoningCheckOutcome> {
  const metadata = await fetchLmStudioMetadata(endpoint, apiKey, wire);
  if (metadata.failure) return checkFailure(metadata.failure);
  if (!metadata.reasoning?.get(model)?.allowedOptions.includes(option)) return checkFailure("reasoning_not_advertised");
  const value = wire[option];
  if (value === null) return checkFailure("reasoning_not_available");

  const selection = { endpoint: normalizeLocalEndpoint(endpoint), model, option };
  const timeout = AbortSignal.timeout(timeoutMs);
  let status: number;
  let text: string;
  try {
    // Sent once: the shared retry helper would load the model again and count against other AI requests.
    const response = await fetch(`${selection.endpoint}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...openAiCompatibleAuthHeaders(endpoint, apiKey) },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: "What is 17 times 23? Reply with the number only." }],
        reasoning_effort: value,
        max_tokens: 512,
        temperature: 0,
        stream: false,
      }),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    status = response.status;
    text = await response.text();
  } catch {
    return checkFailure(timeout.aborted ? "check_timeout" : "server_unreachable");
  }

  if (status === 400 || status === 422) return { ...selection, result: "rejected", message: serverMessage(text) };
  const completion = status >= 200 && status < 300 ? parseCompletion(text) : null;
  if (!completion) return checkFailure("server_error");
  if (hasThought(completion) !== (option === "on")) return { ...selection, result: "ignored", message: null };
  verifiedSelections.add(verifiedKey(selection));
  return { ...selection, result: "applied", message: null };
}
