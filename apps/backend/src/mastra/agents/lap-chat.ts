import { createLapChatAgent } from "@raceiq/assistant/mastra/agents/lap-chat";
import { resolveLapCorners } from "../../tracks/corner-resolution";
import { generateLapAnalysis } from "../../ai/generate-lap-analysis";
import { compareCornerAcrossLapsTool } from "../tools/compare-corner";
import { getLmuSetupKnowledgeTool } from "../tools/lmu-setup-knowledge";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export { buildLapChatInstructions, requiresCornerMetricsLookup, requiresLapInsightsLookup, lapChatPrepareStep, lapChatGroundingProcessor } from "@raceiq/assistant/mastra/agents/lap-chat";

export const lapChatAgent = createLapChatAgent(resolveLapCorners, generateLapAnalysis, {
  compare_corner_across_laps: compareCornerAcrossLapsTool,
  get_tire_temperature_guide: getTireTempGuideTool,
  get_lmu_setup_knowledge: getLmuSetupKnowledgeTool,
});
