import { flagChangeFromSessionFlags, penaltyIssuedFromCount } from "../../detectors/race-control";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

export const iracingRaceControl: AreaCallouts<"iracing", "race-control"> = {
  "flag-change": supported(flagChangeFromSessionFlags),
  "penalty-issued": noData(penaltyIssuedFromCount),
  "track-cut": notBuilt("no-game-branch", "iracing has no track-cut callout"),
  drs: notBuilt("no-game-branch", "iracing has no DRS callout"),
};
