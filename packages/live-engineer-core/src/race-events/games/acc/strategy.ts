import { fuelFromVolume, fuelToFinishFromVolume, pitLaneFromStatus, pushNowFromVolume } from "../../detectors/strategy";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const fuelToFinish = fuelToFinishFromVolume(5);
const pushNow = pushNowFromVolume(5);

export const accStrategy: AreaCallouts<"acc", "strategy"> = {
  "fuel-warning": supported(fuelFromVolume, {
    "pit-this-lap": notBuilt("no-game-branch", "no pit window model"),
    "pit-pit-pit": notBuilt("no-game-branch", "no pit window model"),
  }),
  "fuel-to-finish": supported(fuelToFinish),
  "push-now": supported(pushNow),
  "pit-lane": supported(pitLaneFromStatus),
};
