import type { GameId } from "@raceiq/shared/games/ids";

export type TrackDetailTab = "info" | "laps" | "setups" | "guide" | "debug";

function gameTabs(gameId: GameId | null): readonly TrackDetailTab[] {
  switch (gameId) {
    case "fm-2023":
    case "ac-evo":
      return ["info", "laps", "setups"];
    case "f1-2025":
    case "acc":
      return ["info", "laps", "setups", "guide"];
    default:
      return ["info", "laps"];
  }
}

/** The tabs a game has data for. "info" leads: reference data and index route for unfamiliar tracks. */
export function trackDetailTabs(gameId: GameId | null, development: boolean): readonly TrackDetailTab[] {
  return development ? [...gameTabs(gameId), "debug"] : gameTabs(gameId);
}
