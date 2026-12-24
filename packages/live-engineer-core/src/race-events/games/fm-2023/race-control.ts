import { flagChangeFromFlagStatusInSession, penaltyIssuedFromCount } from "../../detectors/race-control";
import { noData, notBuilt, type AreaCallouts } from "../../types";

export const fm2023RaceControl: AreaCallouts<"fm-2023", "race-control"> = {
  "flag-change": noData(flagChangeFromFlagStatusInSession),
  "penalty-issued": noData(penaltyIssuedFromCount),
  "track-cut": notBuilt("no-game-branch", "fm-2023 has no track-cut callout"),
  drs: notBuilt("no-game-branch", "fm-2023 has no DRS callout"),
};
