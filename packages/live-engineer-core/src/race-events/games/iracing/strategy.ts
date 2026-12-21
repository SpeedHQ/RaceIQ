import { fuelFromVolume, pitLaneFromStatus } from "../../detectors/strategy";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

export const iracingStrategy: AreaCallouts<"iracing", "strategy"> = {
  "fuel-warning": supported(fuelFromVolume, {
    "pit-this-lap": notBuilt("no-game-branch", "no pit window model"),
    "pit-pit-pit": notBuilt("no-game-branch", "no pit window model"),
  }),
  "fuel-to-finish": notBuilt("no-game-branch", "no timed-finish fuel projection for this game"),
  "push-now": notBuilt("no-game-branch", "no timed-finish fuel projection for this game"),
  "pit-lane": noData(pitLaneFromStatus),
};
