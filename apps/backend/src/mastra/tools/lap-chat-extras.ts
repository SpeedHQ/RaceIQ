import { compareCornerAcrossLapsTool } from "./compare-corner";
import { getLmuSetupKnowledgeTool } from "./lmu-setup-knowledge";
import { getTireTempGuideTool } from "./tire-temp-guide";

export const lapChatExtraTools = {
  compare_corner_across_laps: compareCornerAcrossLapsTool,
  get_tire_temperature_guide: getTireTempGuideTool,
  get_lmu_setup_knowledge: getLmuSetupKnowledgeTool,
};
