import { flagChangeFromLmuState } from "../../detectors/race-control";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const lmuRaceControl: AreaCallouts<"lmu", "race-control"> = {
  "flag-change": supported(flagChangeFromLmuState),
  "penalty-issued": notBuilt("no-game-branch", "lmu has no penalty callout"),
  "track-cut": notBuilt("no-game-branch", "lmu has no track-cut callout"),
  drs: notBuilt("no-game-branch", "lmu has no DRS callout"),
};
