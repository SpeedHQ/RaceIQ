import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

/** Fastest valid laps of A's game, track and car, without A and B. Free-roam runs share a map, so their route must match too. */
export function selectFieldLaps(laps: readonly LapMeta[], lapA: LapMeta, lapBId: number | null, count: number): number[] {
  const route = lapA.freeRoamRun?.routeId;
  return laps
    .filter((lap) => lap.id !== lapA.id && lap.id !== lapBId && lap.isValid && lap.lapTime > 0
      && lap.gameId === lapA.gameId && lap.trackId === lapA.trackId && lap.carId === lapA.carId
      && lap.freeRoamRun?.routeId === route && lap.processing.state === "ready")
    .sort((a, b) => a.lapTime - b.lapTime || a.id - b.id)
    .slice(0, count)
    .map((lap) => lap.id);
}
