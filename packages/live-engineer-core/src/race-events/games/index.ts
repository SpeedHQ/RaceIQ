import type { GameId } from "@raceiq/shared/games/ids";
import { allNotBuilt, type FamilyEventOrder, type GameCallouts } from "../types";
import { f12025, f12025EventOrder } from "./f1-2025";
import { acc } from "./acc";
import { acEvo } from "./ac-evo";
import { ams2 } from "./ams2";
import { fm2023 } from "./fm-2023";
import { gt7 } from "./gt7";
import { iracing } from "./iracing";
import { lmu, lmuEventOrder } from "./lmu";
import { raceroomTyreWorn } from "./raceroom/car-health";
import { raceroomSession } from "./raceroom/session";
import { raceroomStrategy } from "./raceroom/strategy";

export const GAME_CALLOUTS: { [G in GameId]: GameCallouts<G> } = {
  "fm-2023": fm2023,
  "f1-2025": f12025,
  acc,
  "ac-evo": acEvo,
  iracing,
  lmu,
  ams2,
  gt7,
  raceroom: {
    ...allNotBuilt("detector-not-implemented", "not built for RaceRoom yet"),
    ...raceroomSession,
    ...raceroomStrategy,
    ...raceroomTyreWorn,
  },
};

export const GAME_EVENT_ORDER: Partial<Record<GameId, FamilyEventOrder>> = { "f1-2025": f12025EventOrder, lmu: lmuEventOrder };
