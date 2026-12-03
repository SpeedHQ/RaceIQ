import { createCompareChatAgent } from "@raceiq/assistant/mastra/agents/compare-chat";
import { resolveLapCorners } from "../../tracks/corner-resolution";
import { generateLapAnalysis } from "../../ai/generate-lap-analysis";
import { cornerActionsTool } from "../tools/corner-actions";

export const compareChatAgent = createCompareChatAgent(resolveLapCorners, generateLapAnalysis, {
  corner_actions: cornerActionsTool,
});
