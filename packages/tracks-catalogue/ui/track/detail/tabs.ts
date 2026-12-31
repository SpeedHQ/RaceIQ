import type { GameId } from "@raceiq/shared/games/ids";

export type TrackDetailTab = "info" | "laps" | "leaderboard" | "setups" | "debug";

function gameTabs(gameId: GameId | null): readonly TrackDetailTab[] {
  switch (gameId) {
    case "fm-2023":
    case "ac-evo":
    case "f1-2025":
    case "acc":
      return ["info", "laps", "setups"];
    default:
      return ["info", "laps"];
  }
}

/** The tabs a game has data for. "info" leads: reference data and index route for unfamiliar tracks. */
export function trackDetailTabs(gameId: GameId | null, development: boolean, leaderboard: boolean): readonly TrackDetailTab[] {
  const tabs = gameTabs(gameId).flatMap((tab): TrackDetailTab[] => tab === "laps" && leaderboard ? [tab, "leaderboard"] : [tab]);
  return development ? [...tabs, "debug"] : tabs;
}
