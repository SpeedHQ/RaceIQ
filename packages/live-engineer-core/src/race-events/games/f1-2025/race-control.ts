import { flagChangeFromFlagStatus, penaltyIssuedFromCount } from "../../detectors/race-control";
import { notBuilt, supported, type AreaCallouts } from "../../types";

export const f12025RaceControl: AreaCallouts<"f1-2025", "race-control"> = {
  "flag-change": supported(flagChangeFromFlagStatus),
  "penalty-issued": supported(penaltyIssuedFromCount),
  "track-cut": notBuilt("no-game-branch", "f1-2025 has no track-cut callout"),
  "standings-penalty": notBuilt("no-game-branch", "f1-2025 has no standings-penalty callout"),
  "incident-limit": notBuilt("no-game-branch", "f1-2025 has no incident-limit callout"),
  "pace-lineup": notBuilt("no-game-branch", "f1-2025 has no pace-lineup callout"),
  drs: notBuilt("no-game-branch", "f1-2025 has no DRS callout"),
};
