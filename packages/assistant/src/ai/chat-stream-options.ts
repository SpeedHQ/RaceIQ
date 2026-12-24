import { openAiReasoningEffort, type OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";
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
