import { createDriverCoachAgent } from "@raceiq/assistant/mastra/agents/driver-coach";
import { driverCoachTools } from "../tools/driver-coach";
import { getLmuSetupKnowledgeTool } from "../tools/lmu-setup-knowledge";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export { buildDriverCoachInstructions } from "@raceiq/assistant/mastra/agents/driver-coach";
export const driverCoachAgent = createDriverCoachAgent(driverCoachTools, {
  get_tire_temperature_guide: getTireTempGuideTool,
  get_lmu_setup_knowledge: getLmuSetupKnowledgeTool,
});
