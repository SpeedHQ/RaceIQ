import {
  gapTrendHandler, multiclassTraffic, opponentLaps, proximityPositions, type GateContext, type OkFrame,
} from "../../detectors/opponents";
import { notBuilt, noData, supported, type AreaCallouts } from "../../types";

/** The board shows gaps only in a race, so a gap trend is proof enough of one. */
const timing = {
  evidence: ["race.race-position"],
  open: (frame: OkFrame<"race.race-position">, context: GateContext): boolean => !context.spectating && !context.pit && frame.ok("race.race-position") !== undefined,
} as const;

export const fm2023Opponents: AreaCallouts<"fm-2023", "opponents"> = {
  "gap-trend": supported(gapTrendHandler({ requires: ["race.race-position"], readiness: [] }, timing)),
  "battle-ahead": notBuilt("no-game-branch", "does not use the gaps read from the game screen yet"),
  "lap-pace-neighbour": notBuilt("no-game-branch", "does not use the gaps read from the game screen yet"),
  incident: notBuilt("no-game-branch", "Forza sends no opponent positions"),
  hazard: notBuilt("no-game-branch", "Forza sends no opponent positions"),
  "heavy-traffic-ahead": notBuilt("no-game-branch", "Forza sends no opponent positions"),
  "risky-driver-near": notBuilt("no-game-branch", "Forza sends no opponent positions"),
  "opponent-lap-completed": noData(opponentLaps),
  "multiclass-traffic": noData(multiclassTraffic),
  "driver-changed": notBuilt("no-game-branch", "driver swaps are only read for ACC"),
  "proximity-spotter": noData(proximityPositions),
};
