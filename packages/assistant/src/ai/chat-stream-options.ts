import { chatGptReasoningLevels, openAiReasoningEffort, type OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { buildGoogleReasoningProviderOptions } from "./google-provider-options";

/**
 * Local thinking models (e.g. Qwen in LM Studio) can reason indefinitely and
 * never reach the answer or a tool call. Disable reasoning like the lap
 * analysis path does, and cap output so a runaway step ends well before
 * Bun.serve's 255s idleTimeout.
 */
export const LOCAL_CHAT_MAX_OUTPUT_TOKENS = 4096;

export const VOICE_REPLY_INSTRUCTION =
  "This reply is read aloud to a driver. Answer in short spoken sentences. Do not use tables, lists, code or Markdown. " +
  "This overrides any layout asked for elsewhere. Say it the way you would over the radio: one main point, what to do, and what to feel for next lap, in about five sentences unless the driver asks for detail. " +
  "Use only the few numbers that matter, rounded for the ear: gaps to the nearest tenth, or hundredth when smaller, and speeds and distances to whole numbers. " +
  "Name corners and straights in words, such as turn one or the straight after turn one, never segment codes such as S2. Do not use parentheses, symbols or abbreviated units.";

export function buildChatStreamOptions(provider: string, model: string, settings: {
  chatReasoningLevel?: OpenAiReasoningLevel;
  chatThinkingBudget?: number | null;
}, voice = false) {
  const local = provider === "openai-compatible";
  return {
    ...(voice ? { system: VOICE_REPLY_INSTRUCTION } : {}),
    ...(local ? { modelSettings: { maxOutputTokens: LOCAL_CHAT_MAX_OUTPUT_TOKENS } } : {}),
    providerOptions: {
      openai: { reasoningEffort: local ? "none" as const : openAiReasoningEffort(provider, settings.chatReasoningLevel) },
      google: buildGoogleReasoningProviderOptions(model, settings.chatThinkingBudget) as never,
    },
  };
}

const ENGINEER_TOOL_STEP_TOKENS = 300;
/** Reasoning is charged to the output, so models that always reason need room to reach the answer. */
const ENGINEER_REASONING_TOKENS = 1024;

function lowestOpenAiEffort(model: string): { effort?: OpenAiReasoningLevel; reasons: boolean } {
  const [known] = chatGptReasoningLevels(model);
  if (known) return { effort: known, reasons: known !== "none" };
  if (/^gpt-5\.\d+(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) return { effort: "none", reasons: false };
  if (/^gpt-5(?:-mini|-nano)?(?:-\d{4}-\d{2}-\d{2})?$/.test(model)) return { effort: "minimal", reasons: true };
  if (/^o\d/.test(model)) return { effort: "low", reasons: true };
  return { reasons: !/^(?:gpt-4|gpt-3|chatgpt)/.test(model) };
}

function lowestGoogleThinking(modelId: string) {
  const model = modelId.trim().toLowerCase();
  if (model.includes("gemma-")) return { reasons: false };
  if (model.includes("gemini-2.5-pro")) return { config: { thinkingBudget: 128 }, reasons: true };
  if (model.includes("gemini-2.5-flash")) return { config: { thinkingBudget: 0 }, reasons: false };
  if (/^gemini-2\.0/.test(model)) return { reasons: false };
  return { config: { thinkingLevel: /gemini-3.*flash/.test(model) ? "minimal" as const : "low" as const }, reasons: true };
}

/** Fastest settings each provider accepts: a driver is waiting for the answer on the radio. */
export function buildEngineerStreamOptions(provider: string, model: string) {
  const openai = provider === "openai" ? lowestOpenAiEffort(model) : null;
  const google = provider === "gemini" ? lowestGoogleThinking(model) : null;
  // Local servers may ignore the request not to reason, and the ChatGPT backend takes no token limit.
  const reasons = openai?.reasons ?? google?.reasons ?? (provider === "openai-compatible" || provider === "chatgpt-subscription");
  return {
    reasons,
    modelSettings: { maxOutputTokens: reasons ? ENGINEER_REASONING_TOKENS : ENGINEER_TOOL_STEP_TOKENS, maxRetries: 0 },
    providerOptions: {
      deepseek: { thinking: { type: "disabled" as const } },
      ...(provider === "openai-compatible" ? { openai: { reasoningEffort: "none" as const } } : {}),
      ...(openai?.effort ? { openai: { reasoningEffort: openai.effort } } : {}),
      ...(google?.config ? { google: { thinkingConfig: { ...google.config, includeThoughts: false } } } : {}),
    },
  };
}
