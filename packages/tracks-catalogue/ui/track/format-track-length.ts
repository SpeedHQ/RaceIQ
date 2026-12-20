import type { GameId } from "@raceiq/shared/games/ids";

/** Format the display only; retain source precision for calculations. */
export function formatTrackLengthKm(lengthKm: number, gameId?: GameId | null): string {
  return gameId === "ams2" ? lengthKm.toFixed(3) : String(lengthKm);
}
