import { flagChangeFromLmuState, trackCutFromLmuLimits } from "../../detectors/race-control";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const lmuRaceControl: AreaCallouts<"lmu", "race-control"> = {
  "flag-change": supported(flagChangeFromLmuState),
  "penalty-issued": notBuilt("no-game-branch", "lmu has no penalty callout"),
  "track-cut": supported(trackCutFromLmuLimits),
  "standings-penalty": notBuilt("no-game-branch", "lmu has no standings-penalty callout"),
  "incident-limit": notBuilt("no-game-branch", "lmu has no incident-limit callout"),
  "pace-lineup": notBuilt("no-game-branch", "lmu has no pace-lineup callout"),
  drs: notBuilt("no-game-branch", "lmu has no DRS callout"),
};
