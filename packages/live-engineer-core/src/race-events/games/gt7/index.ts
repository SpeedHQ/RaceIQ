import type { GameCallouts } from "../../types";
import { gt7Session } from "./session";
import { gt7Strategy } from "./strategy";
import { gt7CarHealth } from "./car-health";
import { gt7RaceControl } from "./race-control";
import { gt7Conditions } from "./conditions";
import { gt7Opponents } from "./opponents";

export const gt7: GameCallouts<"gt7"> = {
  ...gt7Session,
  ...gt7Strategy,
  ...gt7CarHealth,
  ...gt7RaceControl,
  ...gt7Conditions,
  ...gt7Opponents,
};
