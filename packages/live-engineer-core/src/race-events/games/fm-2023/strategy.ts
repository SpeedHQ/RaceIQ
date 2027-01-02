import { fuelFromLapsRemainingWithPitWindow, fuelToFinishFromScreenRaceLength, pitLaneFromStatus } from "../../detectors/strategy";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

export const fm2023Strategy: AreaCallouts<"fm-2023", "strategy"> = {
  "fuel-warning": supported(fuelFromLapsRemainingWithPitWindow),
  "fuel-to-finish": supported(fuelToFinishFromScreenRaceLength({ firstLap: 0 })),
  "push-now": notBuilt("no-game-branch", "no timed-finish fuel projection for this game"),
  "pit-lane": noData(pitLaneFromStatus),
};
