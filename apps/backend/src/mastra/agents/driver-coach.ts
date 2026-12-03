import { createDriverCoachAgent } from "@raceiq/assistant/mastra/agents/driver-coach";
import { driverCoachTools } from "../tools/driver-coach";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export { buildDriverCoachInstructions, DRIVER_COACH_INSTRUCTIONS } from "@raceiq/assistant/mastra/agents/driver-coach";
export const driverCoachAgent = createDriverCoachAgent(driverCoachTools, {
  get_tire_temperature_guide: getTireTempGuideTool,
});
