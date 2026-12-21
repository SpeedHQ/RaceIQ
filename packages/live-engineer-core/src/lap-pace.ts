import type { LapTimeSource, LiveFastestLap, LiveLapPace } from "@raceiq/shared/telemetry/live/gap-trend";

const MAX_LAP_S = 3600;

export interface LapPaceRow {
  carId: string;
  lastLapS: number | null;
  /** Best valid lap; never an invalid lap. */
  bestLapS: number | null;
  classId: string | null;
  name: string | null;
  source: LapTimeSource;
}

export const lapSeconds = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0 && value < MAX_LAP_S ? value : null;

/**
 * Some games fold invalid laps into their best lap. When the per-car validity flag exists, the best is the quickest
 * lap seen as valid; without it the game's own best is used.
 */
export const validBestLap = (nativeBest: number | null, last: number | null, lastValid: unknown, previousValidBest: number | null): number | null => {
  if (typeof lastValid !== "boolean") return nativeBest;
  if (lastValid && last !== null) return previousValidBest === null || last < previousValidBest ? last : previousValidBest;
  return previousValidBest;
};

const delta = (value: number | null, reference: number | null): number | null => value === null || reference === null ? null : value - reference;

export function paceOf(row: LapPaceRow | undefined, player: LapPaceRow | null, isPlayer = false): LiveLapPace | null {
  if (!row || (row.lastLapS === null && row.bestLapS === null)) return null;
  return {
    lastLapS: row.lastLapS,
    bestLapS: row.bestLapS,
    lastLapDeltaS: isPlayer ? null : delta(row.lastLapS, player?.lastLapS ?? null),
    bestLapDeltaS: isPlayer ? null : delta(row.bestLapS, player?.bestLapS ?? null),
    source: row.source,
  };
}

export function fastestLapOf(rows: Iterable<LapPaceRow>, player: LapPaceRow | null, playerClassId: string | null): LiveFastestLap | null {
  const all = [...rows];
  const classes = new Set<string>();
  for (const row of all) if (row.classId) classes.add(row.classId);
  const scoped = classes.size > 1 && playerClassId !== null;
  let best: LapPaceRow | null = null;
  for (const row of all) {
    if (row.bestLapS === null || (scoped && row.classId !== playerClassId)) continue;
    if (best === null || row.bestLapS < best.bestLapS!) best = row;
  }
  if (best === null) return null;
  return {
    carId: best.carId,
    name: best.name,
    lapS: best.bestLapS!,
    isPlayer: player !== null && best.carId === player.carId,
    scope: scoped ? "class" : "overall",
    source: best.source,
  };
}
