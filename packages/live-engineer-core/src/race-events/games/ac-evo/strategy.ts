import { fuelFromSteadyVolume, fuelToFinishOnRaceClock, pitLaneFromStatus, pushNowOnRaceClock } from "../../detectors/strategy";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const acEvoStrategy: AreaCallouts<"ac-evo", "strategy"> = {
  "fuel-warning": supported(fuelFromSteadyVolume, {
    "pit-this-lap": notBuilt("no-game-branch", "no pit window model"),
    "pit-pit-pit": notBuilt("no-game-branch", "no pit window model"),
  }),
  "fuel-to-finish": supported(fuelToFinishOnRaceClock),
  "push-now": supported(pushNowOnRaceClock),
  "pit-lane": supported(pitLaneFromStatus),
};
