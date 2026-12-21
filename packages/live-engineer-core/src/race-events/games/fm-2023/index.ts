import type { GameCallouts } from "../../types";
import { fm2023Session } from "./session";
import { fm2023Strategy } from "./strategy";
import { fm2023CarHealth } from "./car-health";
import { fm2023RaceControl } from "./race-control";
import { fm2023Conditions } from "./conditions";
import { fm2023Opponents } from "./opponents";

export const fm2023: GameCallouts<"fm-2023"> = {
  ...fm2023Session,
  ...fm2023Strategy,
  ...fm2023CarHealth,
  ...fm2023RaceControl,
  ...fm2023Conditions,
  ...fm2023Opponents,
};
