import { createLiveRaceEngineerAgent } from "@raceiq/assistant/mastra/agents/live-race-engineer";
import { resolveLapCorners } from "../../tracks/corner-resolution";
import { lapChatExtraTools } from "../tools/lap-chat-extras";
import { createLiveEngineerTools } from "../tools/live-engineer-extras";

export const liveRaceEngineerAgent = createLiveRaceEngineerAgent(resolveLapCorners, { ...lapChatExtraTools, ...createLiveEngineerTools() });
