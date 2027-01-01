import { notBuilt, type AreaCallouts } from "../../types";

export const ams2RaceControl: AreaCallouts<"ams2", "race-control"> = {
  "flag-change": notBuilt("no-game-branch", "ams2 has no flag callout"),
  "penalty-issued": notBuilt("no-game-branch", "ams2 has no penalty callout"),
  "track-cut": notBuilt("no-game-branch", "ams2 has no track-cut callout"),
  "standings-penalty": notBuilt("no-game-branch", "ams2 has no standings-penalty callout"),
  "incident-limit": notBuilt("no-game-branch", "ams2 has no incident-limit callout"),
  "pace-lineup": notBuilt("no-game-branch", "ams2 has no pace-lineup callout"),
  drs: notBuilt("no-game-branch", "ams2 has no DRS callout"),
};
