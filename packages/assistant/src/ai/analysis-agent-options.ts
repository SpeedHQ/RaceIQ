import type { ZodType } from "zod";
import { openAiReasoningEffort, type OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { buildGoogleThinkingProviderOptions } from "./google-provider-options";

interface AnalysisRunConfig {
  provider: string;
  model: string;
  reasoningLevel?: OpenAiReasoningLevel;
  thinkingBudget?: number | null;
}

function analysisModelSettings(provider: string, maxOutputTokens: number) {
  return provider === "chatgpt-subscription" ? { maxRetries: 0 } : { maxOutputTokens, temperature: 0 };
}

/** Per-call agent options for the inputs comparison (compare engineer). Production and model evals both use these. */
export function buildCompareEngineerRunOptions(input: AnalysisRunConfig & { schema: ZodType }): Record<string, unknown> {
  return {
    structuredOutput: {
      schema: input.schema,
      // LM Studio only accepts `response_format: json_schema` (it rejects
      // json_object), and for reasoning models such as qwen3.5 it emits the
      // schema-constrained JSON into `reasoning_content` while leaving
      // `content` empty — so no object is ever parsed. Prompt injection keeps
      // the answer on the plain-text channel, which those models fill
      // normally. Hosted providers parse native structured output fine, so
      // only the local path opts in.
      ...(input.provider === "openai-compatible" || input.provider === "anthropic" ? { jsonPromptInjection: true } : {}),
    },
    // Cap output so a thinking model cannot reason past Bun.serve's 255s
    // idleTimeout. DeepSeek needs a larger budget for the full comparison.
    modelSettings: analysisModelSettings(input.provider, input.provider === "deepseek" ? 16384 : 8192),
    providerOptions: {
      openai: { reasoningEffort: openAiReasoningEffort(input.provider, input.reasoningLevel) },
      google: buildGoogleThinkingProviderOptions(input.model || "gemini-flash-latest", input.thinkingBudget),
    },
  };
}
