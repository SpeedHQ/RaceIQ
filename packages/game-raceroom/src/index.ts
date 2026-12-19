import { raceRoomAdapter } from "@raceiq/game-raceroom-metadata/index";
import { LapDetector } from "@raceiq/game-sdk/lap-detection/detector";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import { renderAnalystSchemaForPrompt } from "@raceiq/game-sdk/ai/schemas";
import { raceRoomParser } from "./game-parser";
import { RACE_ROOM_LAP_POLICY } from "./lap-policy";

export const raceRoomServerAdapter: ServerGameAdapter = {
  ...raceRoomAdapter,
  processNames: ["RRRE.exe", "RRRE64.exe"],
  ...raceRoomParser,
  lapPolicy: RACE_ROOM_LAP_POLICY,
  createLapDetector: options => new LapDetector({ ...options, bypassPacketRateFilter: true, policy: RACE_ROOM_LAP_POLICY }),
  runtime: {
    pit: { seedFuelFromHistory: true, seedTireWearFromHistory: true, useDistanceBasedWearCurves: true },
    bestLapFromSession: false,
  },
  aiSystemPrompt: `You are a RaceRoom Racing Experience driving coach. Use supplied telemetry only. Return JSON matching: ${renderAnalystSchemaForPrompt()}`,
};
