import type { ZodType } from "zod";
import { openAiReasoningEffort, type OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { AnalystModelOutputSchema } from "@raceiq/backend-core/ai/output-schema";
import { buildGoogleThinkingProviderOptions } from "./google-provider-options";
import type { BoundMastraModel } from "../mastra/model";

interface AnalysisRunConfig {
  provider: string;
  model: string;
  reasoningLevel?: OpenAiReasoningLevel;
  thinkingBudget?: number | null;
}

function analysisModelSettings(provider: string, maxOutputTokens: number) {
  return provider === "chatgpt-subscription" ? { maxRetries: 0 } : { maxOutputTokens, temperature: 0 };
}

/** Per-call agent options for lap-analysis report generation. Production and model evals both use these. */
export function buildLapAnalysisRunOptions(input: AnalysisRunConfig & {
  /** Model used for the separate tool-free structuring pass on openai-compatible providers. */
  structuringModel?: BoundMastraModel;
}): Record<string, unknown> {
  return {
    maxSteps: 2,
    activeTools: ["read_report_windows", "get_lap_window"],
    prepareStep: ({ stepNumber }: { stepNumber: number }) => stepNumber === 0 ? {} : { activeTools: [], toolChoice: "none" },
    modelSettings: analysisModelSettings(input.provider, 8192),
    structuredOutput: {
      schema: AnalystModelOutputSchema,
      // LM Studio cannot combine tool and output grammars. Preserve tool
      // analysis, then constrain a separate, tool-free structuring pass.
      ...(input.provider === "openai-compatible"
        ? { model: input.structuringModel, jsonPromptInjection: false }
        : { jsonPromptInjection: "auto" }),
    },
    providerOptions: {
      openai: input.provider === "anthropic" ? {} : {
        reasoningEffort: input.provider === "openai-compatible" ? "none" : openAiReasoningEffort(input.provider, input.reasoningLevel),
      },
      google: buildGoogleThinkingProviderOptions(input.model, input.thinkingBudget),
    },
  };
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
