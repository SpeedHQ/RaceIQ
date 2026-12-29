import { fuelFromVolume, fuelToFinishWithWhiteFlagLap, pitLaneFromPitRoad, pushNowWithWhiteFlagLap } from "../../detectors/strategy";
import { IRSDK_FLAGS } from "../../status";
import { notBuilt, supported, type AreaCallouts } from "../../types";

const RACE = { racingState: 4, whiteBit: IRSDK_FLAGS.white };

export const iracingStrategy: AreaCallouts<"iracing", "strategy"> = {
  "fuel-warning": supported(fuelFromVolume, {
    "pit-this-lap": notBuilt("no-game-branch", "no pit window model"),
    "pit-pit-pit": notBuilt("no-game-branch", "no pit window model"),
  }),
  "fuel-to-finish": supported(fuelToFinishWithWhiteFlagLap(RACE)),
  "push-now": supported(pushNowWithWhiteFlagLap(RACE)),
  "pit-lane": supported(pitLaneFromPitRoad),
};
