import type { GameCallouts } from "../../types";
import { ams2Session } from "./session";
import { ams2Strategy } from "./strategy";
import { ams2CarHealth } from "./car-health";
import { ams2RaceControl } from "./race-control";
import { ams2Conditions } from "./conditions";
import { ams2Opponents } from "./opponents";

export const ams2: GameCallouts<"ams2"> = {
  ...ams2Session,
  ...ams2Strategy,
  ...ams2CarHealth,
  ...ams2RaceControl,
  ...ams2Conditions,
  ...ams2Opponents,
};
