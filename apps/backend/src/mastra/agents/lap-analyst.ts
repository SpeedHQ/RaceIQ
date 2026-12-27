import { createLapAnalystAgent } from "@raceiq/assistant/mastra/agents/lap-analyst";
import { resolveLapCorners } from "../../tracks/corner-resolution";

import { compareCornerAcrossLapsTool } from "../tools/compare-corner";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export const lapAnalystAgent = createLapAnalystAgent(resolveLapCorners, {
  compare_corner_across_laps: compareCornerAcrossLapsTool,
  get_tire_temperature_guide: getTireTempGuideTool,
});

export let runtimeLapAnalystAgent = lapAnalystAgent;

export function setRuntimeLapAnalystAgent(agent: typeof lapAnalystAgent) {
  runtimeLapAnalystAgent = agent;
}
