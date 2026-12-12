import { createLapAnalystAgent } from "@raceiq/assistant/mastra/agents/lap-analyst";
import { resolveLapCorners } from "../../tracks/corner-resolution";

import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export const lapAnalystAgent = createLapAnalystAgent(resolveLapCorners, {
  get_tire_temperature_guide: getTireTempGuideTool,
});

export let runtimeLapAnalystAgent = lapAnalystAgent;

export function setRuntimeLapAnalystAgent(agent: typeof lapAnalystAgent) {
  runtimeLapAnalystAgent = agent;
}
