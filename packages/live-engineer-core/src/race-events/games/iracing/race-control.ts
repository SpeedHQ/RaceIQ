import { flagChangeFromSessionFlags, incidentLimitFromCount, paceLineupFromPaceRow, penaltyIssuedFromCount } from "../../detectors/race-control";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

export const iracingRaceControl: AreaCallouts<"iracing", "race-control"> = {
  "flag-change": supported(flagChangeFromSessionFlags),
  "penalty-issued": noData(penaltyIssuedFromCount),
  "track-cut": notBuilt("no-game-branch", "iracing has no track-cut callout"),
  "standings-penalty": notBuilt("no-game-branch", "iracing has no standings-penalty callout"),
  "incident-limit": supported(incidentLimitFromCount),
  "pace-lineup": supported(paceLineupFromPaceRow),
  drs: notBuilt("no-game-branch", "iracing has no DRS callout"),
};
