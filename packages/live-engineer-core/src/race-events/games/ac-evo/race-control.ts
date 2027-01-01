import { drsFromActiveFlag, flagChangeFromFlagStatus, penaltyIssuedFromCount, standingsPenaltyFromScreen, trackCutOnInvalidLap } from "../../detectors/race-control";
import { noData, notBuilt, supported, type AreaCallouts } from "../../types";

export const acEvoRaceControl: AreaCallouts<"ac-evo", "race-control"> = {
  "flag-change": supported(flagChangeFromFlagStatus),
  "penalty-issued": noData(penaltyIssuedFromCount),
  "track-cut": supported(trackCutOnInvalidLap),
  "standings-penalty": supported(standingsPenaltyFromScreen),
  "incident-limit": notBuilt("no-game-branch", "ac-evo has no incident-limit callout"),
  "pace-lineup": notBuilt("no-game-branch", "ac-evo has no pace-lineup callout"),
  drs: supported(drsFromActiveFlag),
};
