import { flagChangeFromFlagStatus, penaltyIssuedFromCode } from "../../detectors/race-control";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const accRaceControl: AreaCallouts<"acc", "race-control"> = {
  "flag-change": supported(flagChangeFromFlagStatus),
  "penalty-issued": supported(penaltyIssuedFromCode),
  "track-cut": notBuilt("no-game-branch", "acc has no track-cut callout"),
  "standings-penalty": notBuilt("no-game-branch", "acc has no standings-penalty callout"),
  "incident-limit": notBuilt("no-game-branch", "acc has no incident-limit callout"),
  "pace-lineup": notBuilt("no-game-branch", "acc has no pace-lineup callout"),
  drs: notBuilt("no-game-branch", "acc has no DRS callout"),
};
