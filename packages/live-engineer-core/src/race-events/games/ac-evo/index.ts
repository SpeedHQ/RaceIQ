import type { GameCallouts } from "../../types";
import { acEvoSession } from "./session";
import { acEvoStrategy } from "./strategy";
import { acEvoCarHealth } from "./car-health";
import { acEvoRaceControl } from "./race-control";
import { acEvoConditions } from "./conditions";
import { acEvoOpponents } from "./opponents";

export const acEvo: GameCallouts<"ac-evo"> = {
  ...acEvoSession,
  ...acEvoStrategy,
  ...acEvoCarHealth,
  ...acEvoRaceControl,
  ...acEvoConditions,
  ...acEvoOpponents,
};
