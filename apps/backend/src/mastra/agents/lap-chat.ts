import { createLapChatAgent } from "@raceiq/assistant/mastra/agents/lap-chat";
import { resolveLapCorners } from "../../tracks/corner-resolution";
import { generateLapAnalysis } from "../../ai/generate-lap-analysis";
import { cornerActionsTool } from "../tools/corner-actions";

export { buildLapChatInstructions, requiresCornerMetricsLookup, requiresLapInsightsLookup, lapChatPrepareStep, lapChatGroundingProcessor } from "@raceiq/assistant/mastra/agents/lap-chat";
export const lapChatAgent = createLapChatAgent(resolveLapCorners, generateLapAnalysis, {
  corner_actions: cornerActionsTool,
});
