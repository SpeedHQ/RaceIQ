import { createDriverCoachAgent } from "@raceiq/assistant/mastra/agents/driver-coach";
import { driverCoachTools } from "../tools/driver-coach";

export { buildDriverCoachInstructions } from "@raceiq/assistant/mastra/agents/driver-coach";
export const driverCoachAgent = createDriverCoachAgent(driverCoachTools);
