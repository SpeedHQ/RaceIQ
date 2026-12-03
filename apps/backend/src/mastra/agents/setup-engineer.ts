import { createSetupEngineerAgent } from "@raceiq/assistant/mastra/agents/setup-engineer";
import { setupEngineerTools } from "../tools/setup-engineer";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export { buildSetupEngineerSystemPrompt, SETUP_ENGINEER_INSTRUCTIONS, type SetupEngineerSessionContext } from "@raceiq/assistant/mastra/agents/setup-engineer";

export const setupEngineerAgent = createSetupEngineerAgent(setupEngineerTools, {
  get_tire_temperature_guide: getTireTempGuideTool,
});
