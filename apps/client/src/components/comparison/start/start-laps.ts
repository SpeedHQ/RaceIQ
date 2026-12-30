import { formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

export type LapOwner = "mine" | "others" | "all";
export type LapSort = "newest" | "fastest";

export interface LapFilters {
  favorites: boolean;
  clean: boolean;
  notes: boolean;
  carId: string | null;
  tuneName: string | null;
}

export const NO_FILTERS: LapFilters = { favorites: false, clean: false, notes: false, carId: null, tuneName: null };

export const isFiltered = ({ favorites, clean, notes, carId, tuneName }: LapFilters) => favorites || clean || notes || carId !== null || tuneName !== null;

export const isOthersLap = (lap: LapMeta) => lap.ownership === "others";

export const ownedBy = (laps: readonly LapMeta[], owner: LapOwner) => laps.filter((lap) => owner === "all" || isOthersLap(lap) === (owner === "others"));

const hasMarks = (lap: LapMeta, { favorites, clean, notes }: LapFilters) => (!favorites || !!lap.isFavorite) && (!clean || lap.isValid) && (!notes || !!lap.notes);

const hasCarAndTune = (lap: LapMeta, { carId, tuneName }: LapFilters) => (carId === null || lap.carId === carId) && (tuneName === null || lap.tuneName === tuneName);

export const filteredLaps = (laps: readonly LapMeta[], filters: LapFilters) => laps.filter((lap) => hasMarks(lap, filters) && hasCarAndTune(lap, filters));

/** Recordings whose telemetry is missing or still being processed cannot be compared. */
export const canCompareLap = (lap: LapMeta) => lap.telemetryAvailable !== false && lap.processing.state === "ready";

export function fastestLap(laps: readonly LapMeta[]): LapMeta | null {
  let best: LapMeta | null = null;
  for (const lap of laps) if (lap.isValid && (!best || lap.lapTime < best.lapTime)) best = lap;
  return best;
}

/** Clean laps first, each part from fast to slow. */
export const byLapTime = (laps: readonly LapMeta[]) => [...laps].sort((a, b) => Number(b.isValid) - Number(a.isValid) || a.lapTime - b.lapTime);

/** The laps of each session in driving order, the newest session first. */
export function bySession(laps: readonly LapMeta[]): LapMeta[][] {
  const sessions = new Map<number, LapMeta[]>();
  for (const lap of laps) {
    const session = sessions.get(lap.sessionId);
    if (session) session.push(lap);
    else sessions.set(lap.sessionId, [lap]);
  }
  for (const session of sessions.values()) session.sort((a, b) => a.lapNumber - b.lapNumber || a.id - b.id);
  return [...sessions.values()].sort(([a], [b]) => b!.createdAt.localeCompare(a!.createdAt) || b!.sessionId - a!.sessionId);
}

export interface LapPair {
  base: LapMeta | null;
  target: LapMeta | null;
}

/** The faster of two clean laps is always the target. */
function ordered({ base, target }: LapPair): LapPair {
  const swaps = base?.isValid && target?.isValid && base.lapTime < target.lapTime;
  return swaps ? { base: target, target: base } : { base, target };
}

/** Takes a picked lap out of the pair, or puts a new one in. With two laps picked, the new one replaces the target. */
export function pickLap({ base, target }: LapPair, lap: LapMeta): LapPair {
  if (base?.id === lap.id) return { base: null, target };
  if (target?.id === lap.id) return { base, target: null };
  if (!base) return ordered({ base: lap, target });
  return ordered({ base, target: lap });
}

/** A signed time without its unit, for places that repeat it. */
export const signedTime = (seconds: number | null, digits = 3) => formatSignedSeconds(seconds, digits).replace(" s", "");
