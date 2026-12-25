import { createLapChatAgent } from "@raceiq/assistant/mastra/agents/lap-chat";
import { resolveLapCorners } from "../../tracks/corner-resolution";
import { generateLapAnalysis } from "../../ai/generate-lap-analysis";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export { buildLapChatInstructions, requiresCornerMetricsLookup, requiresLapInsightsLookup, lapChatPrepareStep, lapChatGroundingProcessor } from "@raceiq/assistant/mastra/agents/lap-chat";

export const lapChatAgent = createLapChatAgent(resolveLapCorners, generateLapAnalysis, {
  get_tire_temperature_guide: getTireTempGuideTool,
});
