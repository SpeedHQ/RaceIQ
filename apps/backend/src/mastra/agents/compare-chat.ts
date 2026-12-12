import { createCompareChatAgent } from "@raceiq/assistant/mastra/agents/compare-chat";
import { resolveLapCorners } from "../../tracks/corner-resolution";
import { generateLapAnalysis } from "../../ai/generate-lap-analysis";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";
import { cornerActionsTool } from "../tools/corner-actions";

export const compareChatAgent = createCompareChatAgent(resolveLapCorners, generateLapAnalysis, {
  get_tire_temperature_guide: getTireTempGuideTool,
  corner_actions: cornerActionsTool,
});
