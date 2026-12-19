import type { FamilyEventOrder, GameCallouts } from "../../types";
import { f12025Session } from "./session";
import { f12025Strategy } from "./strategy";
import { f12025CarHealth } from "./car-health";
import { f12025RaceControl } from "./race-control";
import { f12025Conditions } from "./conditions";
import { f12025Opponents } from "./opponents";

export const f12025EventOrder: FamilyEventOrder = { LapCounter: ["final-lap", "race-start", "lap-count"] };

export const f12025: GameCallouts<"f1-2025"> = {
  ...f12025Session,
  ...f12025Strategy,
  ...f12025CarHealth,
  ...f12025RaceControl,
  ...f12025Conditions,
  ...f12025Opponents,
};
