import type { FamilyEventOrder, GameCallouts } from "../../types";
import { lmuSession } from "./session";
import { lmuStrategy } from "./strategy";
import { lmuCarHealth } from "./car-health";
import { lmuRaceControl } from "./race-control";
import { lmuConditions } from "./conditions";
import { lmuOpponents } from "./opponents";

export const lmuEventOrder: FamilyEventOrder = { LapCounter: ["lap-count", "race-start", "final-lap"] };

export const lmu: GameCallouts<"lmu"> = {
  ...lmuSession,
  ...lmuStrategy,
  ...lmuCarHealth,
  ...lmuRaceControl,
  ...lmuConditions,
  ...lmuOpponents,
};
