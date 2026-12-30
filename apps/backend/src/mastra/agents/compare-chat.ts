import { createCompareChatAgent } from "@raceiq/assistant/mastra/agents/compare-chat";
import { resolveLapCorners } from "../../tracks/corner-resolution";
import { compareCornerAcrossLapsTool } from "../tools/compare-corner";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export const compareChatAgent = createCompareChatAgent(resolveLapCorners, {
  compare_corner_across_laps: compareCornerAcrossLapsTool,
  get_tire_temperature_guide: getTireTempGuideTool,
});
