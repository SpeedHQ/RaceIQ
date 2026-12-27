import { createSetupEngineerAgent } from "@raceiq/assistant/mastra/agents/setup-engineer";
import { setupEngineerTools } from "../tools/setup-engineer";
import { getLmuSetupKnowledgeTool } from "../tools/lmu-setup-knowledge";
import { getTireTempGuideTool } from "../tools/tire-temp-guide";

export { buildSetupEngineerSystemPrompt, type SetupEngineerSessionContext } from "@raceiq/assistant/mastra/agents/setup-engineer";
export const setupEngineerAgent = createSetupEngineerAgent(setupEngineerTools, {
  get_tire_temperature_guide: getTireTempGuideTool,
  get_lmu_setup_knowledge: getLmuSetupKnowledgeTool,
});
