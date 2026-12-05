import { createLapAnalystAgent } from "@raceiq/assistant/mastra/agents/lap-analyst";
import { resolveLapCorners } from "../../tracks/corner-resolution";
import { getLmuSetupKnowledgeTool } from "../tools/lmu-setup-knowledge";

export const lapAnalystAgent = createLapAnalystAgent(resolveLapCorners, getLmuSetupKnowledgeTool);

export let runtimeLapAnalystAgent = lapAnalystAgent;

export function setRuntimeLapAnalystAgent(agent: typeof lapAnalystAgent) {
  runtimeLapAnalystAgent = agent;
}
