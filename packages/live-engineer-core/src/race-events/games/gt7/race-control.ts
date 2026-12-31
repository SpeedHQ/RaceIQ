import { notBuilt, type AreaCallouts } from "../../types";

export const gt7RaceControl: AreaCallouts<"gt7", "race-control"> = {
  "flag-change": notBuilt("no-game-branch", "gt7 has no callout branches"),
  "penalty-issued": notBuilt("no-game-branch", "gt7 has no callout branches"),
  "track-cut": notBuilt("no-game-branch", "gt7 has no callout branches"),
  "standings-penalty": notBuilt("no-game-branch", "gt7 has no callout branches"),
  "incident-limit": notBuilt("no-game-branch", "gt7 has no callout branches"),
  "pace-lineup": notBuilt("no-game-branch", "gt7 has no callout branches"),
  drs: notBuilt("no-game-branch", "gt7 has no callout branches"),
};
