import type { GameCallouts } from "../../types";
import { iracingSession } from "./session";
import { iracingStrategy } from "./strategy";
import { iracingCarHealth } from "./car-health";
import { iracingRaceControl } from "./race-control";
import { iracingConditions } from "./conditions";
import { iracingOpponents } from "./opponents";

export const iracing: GameCallouts<"iracing"> = {
  ...iracingSession,
  ...iracingStrategy,
  ...iracingCarHealth,
  ...iracingRaceControl,
  ...iracingConditions,
  ...iracingOpponents,
};
