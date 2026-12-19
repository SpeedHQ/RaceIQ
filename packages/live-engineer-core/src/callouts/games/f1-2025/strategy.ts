import { fuelFromLapsRemaining, pitLaneFromStatus } from "../../blocks/strategy";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const f12025Strategy: AreaCallouts<"f1-2025", "strategy"> = {
  "fuel-warning": supported(fuelFromLapsRemaining, {
    "pit-this-lap": notBuilt("no-game-branch", "no pit window model"),
    "pit-pit-pit": notBuilt("no-game-branch", "no pit window model"),
  }),
  "fuel-to-finish": notBuilt("no-game-branch", "no timed-finish fuel projection for this game"),
  "push-now": notBuilt("no-game-branch", "no timed-finish fuel projection for this game"),
  "pit-lane": supported(pitLaneFromStatus),
};
