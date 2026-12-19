import { flagChangeFromSessionFlags, penaltyIssuedFromCount } from "../../blocks/race-control";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

export const iracingRaceControl: AreaCallouts<"iracing", "race-control"> = {
  "flag-change": supported(flagChangeFromSessionFlags),
  "penalty-issued": noData(penaltyIssuedFromCount),
  drs: notBuilt("no-game-branch", "iracing has no DRS callout"),
};
