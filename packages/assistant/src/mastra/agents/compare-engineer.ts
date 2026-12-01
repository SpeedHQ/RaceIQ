/**
 * Compare Engineer — structured comparison persona.
 *
 * Used by the inputs-comparison flow (POST /api/laps/:a/compare/:b/inputs-analyse).
 * Different from the per-lap analyst: this persona thinks in terms of A vs B,
 * looks for technique differences, and explains where time is gained or lost.
 */
import { agentToolRegistry, type CompareEngineerToolInput } from "../tools/agent-tool-registry";
import { compareEvidenceKey, compareTask } from "../../ai/compare-evidence";
import { Agent, type AgentExecutionOptions } from "@mastra/core/agent";
import { providerConfigFromRequestContext } from "../model";
import { buildCompareEngineerExecutionOptions } from "../../ai/analysis-agent-options";
import type { ToolSet } from "@mastra/core/tools";
import { compareEngineerPersona } from "@raceiq/assistant/ai/compare-engineer";
import { getModel } from "@raceiq/assistant/ai/model-provider";
import { loadSettings } from "@raceiq/backend-core/runtime/config/settings";
import type { ResolveLapCorners } from "@raceiq/assistant/mastra/tools/corner-metrics";
import type { GenerateLapAnalysis } from "@raceiq/assistant/mastra/tools/lap-analysis";
import { DEEPSEEK_AGENT_DEFAULTS } from "@raceiq/assistant/mastra/model";
export function createCompareEngineerAgent(resolveLapCorners: ResolveLapCorners, generateLapAnalysis: GenerateLapAnalysis, setupEngineerTools: CompareEngineerToolInput) {
  const legacyTools = agentToolRegistry.compareEngineer(resolveLapCorners, generateLapAnalysis, setupEngineerTools);
  return new Agent({
  id: "compare-engineer",
  name: "Compare Engineer",
  model: ({ requestContext }) => getModel("analysis", requestContext),
  instructions: ({ requestContext }) => {
    if (requestContext?.get(compareEvidenceKey)) return compareTask;
    const s = loadSettings();
    return (
      compareEngineerPersona(s.unit, s.temperatureUnit, s.language, { json: true }) +
      "\nFor each relevant lap, call `get_lap_analysis` first. Only when a lap's retrieval is unavailable, call `generate_lap_analysis` for that lap. If both report unavailable, state that limitation and do not invent findings."
    );
  },
  defaultOptions: ({ requestContext }): AgentExecutionOptions<undefined> => {
    const config = providerConfigFromRequestContext(requestContext);
    return (config
      ? buildCompareEngineerExecutionOptions(config)
      : DEEPSEEK_AGENT_DEFAULTS) as unknown as AgentExecutionOptions<undefined>;
  },
  tools: (context) => (context.requestContext?.get(compareEvidenceKey) as ToolSet | undefined) ?? legacyTools(context),
  });
}
