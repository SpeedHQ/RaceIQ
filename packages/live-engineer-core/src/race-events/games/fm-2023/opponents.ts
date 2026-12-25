import {
  multiclassTraffic, opponentLaps, proximityPositions,
} from "../../detectors/opponents";
import { notBuilt, noData, type AreaCallouts } from "../../types";

export const fm2023Opponents: AreaCallouts<"fm-2023", "opponents"> = {
  "gap-trend": notBuilt("no-game-branch", "no gap-trend source feeds this game"),
  "battle-ahead": notBuilt("no-game-branch", "no gap-trend source feeds this game"),
  "lap-pace-neighbour": notBuilt("no-game-branch", "no gap-trend source feeds this game"),
  incident: notBuilt("no-game-branch", "no gap-trend source feeds this game"),
  hazard: notBuilt("no-game-branch", "no gap-trend source feeds this game"),
  "heavy-traffic-ahead": notBuilt("no-game-branch", "no gap-trend source feeds this game"),
  "risky-driver-near": notBuilt("no-game-branch", "no gap-trend source feeds this game"),
  "opponent-lap-completed": noData(opponentLaps),
  "multiclass-traffic": noData(multiclassTraffic),
  "driver-changed": notBuilt("no-game-branch", "driver swaps are only read for ACC"),
  "proximity-spotter": noData(proximityPositions),
};
