import { fuelFromVolume } from "../../detectors/strategy";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const ams2Strategy: AreaCallouts<"ams2", "strategy"> = {
  "fuel-warning": supported(fuelFromVolume, {
    "pit-this-lap": notBuilt("no-game-branch", "no pit window model"),
    "pit-pit-pit": notBuilt("no-game-branch", "no pit window model"),
  }),
  "fuel-to-finish": notBuilt("no-game-branch", "no timed-finish fuel projection for this game"),
  "push-now": notBuilt("no-game-branch", "no timed-finish fuel projection for this game"),
  "pit-lane": notBuilt("no-game-branch", "the game sends pit road status, but pit lane calls do not use it yet"),
};
