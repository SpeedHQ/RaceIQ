import { createRaceStrategistAgent } from "@raceiq/assistant/mastra/agents/race-strategist";
import { raceStrategistTools } from "../tools/race-strategist";

export const raceStrategistAgent = createRaceStrategistAgent(raceStrategistTools);
