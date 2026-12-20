import { drsFromActiveFlag, flagChangeFromFlagStatus, penaltyIssuedFromCount } from "../../detectors/race-control";
import { noData, supported, type AreaCallouts } from "../../types";

export const acEvoRaceControl: AreaCallouts<"ac-evo", "race-control"> = {
  "flag-change": supported(flagChangeFromFlagStatus),
  "penalty-issued": noData(penaltyIssuedFromCount),
  drs: supported(drsFromActiveFlag),
};
