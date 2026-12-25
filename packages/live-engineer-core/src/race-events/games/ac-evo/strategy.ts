import { fuelFromSteadyVolume, fuelToFinishFromLapsRemaining, pitLaneFromStatus, pushNowFromLapsRemaining } from "../../detectors/strategy";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const acEvoStrategy: AreaCallouts<"ac-evo", "strategy"> = {
  "fuel-warning": supported(fuelFromSteadyVolume, {
    "pit-this-lap": notBuilt("no-game-branch", "no pit window model"),
    "pit-pit-pit": notBuilt("no-game-branch", "no pit window model"),
  }),
  "fuel-to-finish": supported(fuelToFinishFromLapsRemaining),
  "push-now": supported(pushNowFromLapsRemaining),
  "pit-lane": supported(pitLaneFromStatus),
};
