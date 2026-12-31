import { flagChangeFromFlagStatusInSession, penaltyIssuedFromCount, standingsPenaltyFromScreen } from "../../detectors/race-control";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

export const fm2023RaceControl: AreaCallouts<"fm-2023", "race-control"> = {
  "flag-change": noData(flagChangeFromFlagStatusInSession),
  "penalty-issued": noData(penaltyIssuedFromCount),
  "track-cut": notBuilt("no-game-branch", "fm-2023 has no track-cut callout"),
  "standings-penalty": supported(standingsPenaltyFromScreen),
  "incident-limit": notBuilt("no-game-branch", "fm-2023 has no incident-limit callout"),
  "pace-lineup": notBuilt("no-game-branch", "fm-2023 has no pace-lineup callout"),
  drs: notBuilt("no-game-branch", "fm-2023 has no DRS callout"),
};
