import { proximityPositions } from "../../blocks/opponents";
import { notBuilt, noData, type AreaCallouts } from "../../types";

const gapSource = notBuilt("no-game-branch", "no gap-trend source feeds this game");

export const ams2Opponents: AreaCallouts<"ams2", "opponents"> = {
  "gap-trend": gapSource,
  "battle-ahead": gapSource,
  incident: gapSource,
  hazard: gapSource,
  "opponent-lap-completed": notBuilt("no-game-branch", "AMS2 has no required ids for this family"),
  "multiclass-traffic": notBuilt("no-game-branch", "AMS2 has no required ids for this family"),
  "driver-changed": notBuilt("no-game-branch", "driver swaps are only read for ACC"),
  "proximity-spotter": noData(proximityPositions),
  "spotter-position": notBuilt("no-game-branch", "AMS2 has no required ids for this family"),
};
