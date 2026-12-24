import { openAiReasoningEffort, type OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { buildGoogleReasoningProviderOptions } from "./google-provider-options";

/**
 * Local thinking models (e.g. Qwen in LM Studio) can reason indefinitely and
 * never reach the answer or a tool call. Disable reasoning like the lap
 * analysis path does, and cap output so a runaway step ends well before
 * Bun.serve's 255s idleTimeout.
 */
export const LOCAL_CHAT_MAX_OUTPUT_TOKENS = 4096;

export function buildChatStreamOptions(provider: string, model: string, settings: {
  chatReasoningLevel?: OpenAiReasoningLevel;
  chatThinkingBudget?: number | null;
}) {
  const local = provider === "openai-compatible";
  return {
    ...(local ? { modelSettings: { maxOutputTokens: LOCAL_CHAT_MAX_OUTPUT_TOKENS } } : {}),
    providerOptions: {
      openai: { reasoningEffort: local ? "none" as const : openAiReasoningEffort(provider, settings.chatReasoningLevel) },
      google: buildGoogleReasoningProviderOptions(model, settings.chatThinkingBudget) as never,
    },
  };
}
