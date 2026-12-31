import { createCompareEngineerAgent } from "@raceiq/assistant/mastra/agents/compare-engineer";
import { resolveLapCorners } from "../../tracks/corner-resolution";
import { setupEngineerTools } from "../tools/setup-engineer";
import { compareCornerAcrossLapsTool } from "../tools/compare-corner";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export const compareEngineerAgent = createCompareEngineerAgent(resolveLapCorners, setupEngineerTools, {
  compare_corner_across_laps: compareCornerAcrossLapsTool,
  get_tire_temperature_guide: getTireTempGuideTool,
});
