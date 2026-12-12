import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { TrackLap } from "../../../contracts/laps";

/** Stats describe the most recent laps so old pace does not bury current form. */
export const PACE_LAP_LIMIT = 100;

export interface SessionPace {
  key: string;
  createdAt: string | null;
  laps: TrackLap[];
  best: number;
  median: number;
  p25: number;
  p75: number;
  /** Spread of the middle half of the session's laps. */
  spread: number;
  sectorBests: number[] | null;
  theoretical: number | null;
  /** Session best lap minus the session's theoretical best. */
  leftOnTable: number | null;
}

export interface PaceStats {
  lapCount: number;
  /** The recent pace laps in recording order. */
  laps: TrackLap[];
  sessions: SessionPace[];
  best: TrackLap;
  median: number;
  /** Spread of the middle half of all recent laps. */
  spread: number;
  theoretical: { total: number; gap: number; sectors: { time: number; lap: TrackLap }[] } | null;
  carBests: { carId: string; carName: string; best: number }[];
}

export function isPaceStatLap(lap: TrackLap): boolean {
  return lap.isValid !== false && isPaceLap(lap.classification);
}

/** Laps recorded without a session are grouped by the day they were driven. */
export function lapSessionKey(lap: TrackLap): string {
  return lap.sessionId != null ? `session:${lap.sessionId}` : `day:${lap.createdAt?.slice(0, 10) ?? ""}`;
}

function quantile(sorted: number[], fraction: number): number {
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function hasFullSectors(lap: TrackLap, sectorCount: number): boolean {
  return sectorCount >= 2 && lap.sectorTimes?.length === sectorCount && lap.sectorTimes.every((time) => time > 0);
}

function fastestPerSector(laps: TrackLap[], sectorCount: number): { time: number; lap: TrackLap }[] | null {
  const withSectors = laps.filter((lap) => hasFullSectors(lap, sectorCount));
  if (withSectors.length === 0) return null;
  return Array.from({ length: sectorCount }, (_, index) => {
    const lap = withSectors.reduce((best, candidate) => (candidate.sectorTimes![index] < best.sectorTimes![index] ? candidate : best));
    return { time: lap.sectorTimes![index], lap };
  });
}

function sessionPace(key: string, laps: TrackLap[], sectorCount: number): SessionPace {
  const times = laps.map((lap) => lap.lapTime).sort((a, b) => a - b);
  const sectors = fastestPerSector(laps, sectorCount);
  const theoretical = sectors ? sectors.reduce((sum, sector) => sum + sector.time, 0) : null;
  const p25 = quantile(times, 0.25);
  const p75 = quantile(times, 0.75);
  return {
    key,
    createdAt: laps[0].createdAt ?? null,
    laps,
    best: times[0],
    median: quantile(times, 0.5),
    p25,
    p75,
    spread: p75 - p25,
    sectorBests: sectors ? sectors.map((sector) => sector.time) : null,
    theoretical,
    leftOnTable: theoretical != null ? times[0] - theoretical : null,
  };
}

/**
 * Pace of the last {@link PACE_LAP_LIMIT} valid pace laps, per session in recording order.
 * Free-roam runs follow an open route, so circuit categories (in/out/pit lap) do not apply, and the run timer keeps
 * running through a car reset: every run counts unless invalidated for another reason.
 */
export function buildPaceStats(laps: TrackLap[], sectorCount: number, freeRoamRuns = false): PaceStats | null {
  const counts = freeRoamRuns ? (lap: TrackLap) => lap.isValid !== false || lap.invalidReason === "car reset" : isPaceStatLap;
  const recent = laps.filter(counts).sort((a, b) => a.lapId - b.lapId).slice(-PACE_LAP_LIMIT);
  if (recent.length === 0) return null;

  const bySession = new Map<string, TrackLap[]>();
  const carBests = new Map<string, { carId: string; carName: string; best: number }>();
  for (const lap of recent) {
    const key = lapSessionKey(lap);
    const group = bySession.get(key);
    if (group) group.push(lap);
    else bySession.set(key, [lap]);
    const car = carBests.get(lap.carId);
    if (!car) carBests.set(lap.carId, { carId: lap.carId, carName: lap.carName, best: lap.lapTime });
    else if (lap.lapTime < car.best) car.best = lap.lapTime;
  }

  const best = recent.reduce((fastest, lap) => (lap.lapTime < fastest.lapTime ? lap : fastest));
  const times = recent.map((lap) => lap.lapTime).sort((a, b) => a - b);
  const sectors = fastestPerSector(recent, sectorCount);
  const total = sectors?.reduce((sum, sector) => sum + sector.time, 0);
  return {
    lapCount: recent.length,
    laps: recent,
    sessions: [...bySession].map(([key, sessionLaps]) => sessionPace(key, sessionLaps, sectorCount)),
    best,
    median: quantile(times, 0.5),
    spread: quantile(times, 0.75) - quantile(times, 0.25),
    theoretical: sectors && total != null ? { total, gap: best.lapTime - total, sectors } : null,
    carBests: [...carBests.values()].sort((a, b) => a.best - b.best),
  };
}

/** Median of each value and the values before it, up to `window` values. */
export function rollingMedian(values: number[], window: number): number[] {
  return values.map((_, index) => quantile(values.slice(Math.max(0, index + 1 - window), index + 1).sort((a, b) => a - b), 0.5));
}

/** Lap-time standard deviation of each session driven in one car, matching the home dashboard's consistency. */
export function sessionDeviations(sessions: SessionPace[]): number[] {
  const deviations: number[] = [];
  for (const { laps } of sessions) {
    if (laps.length < 2 || laps.some((lap) => lap.carId !== laps[0].carId)) continue;
    const mean = laps.reduce((sum, lap) => sum + lap.lapTime, 0) / laps.length;
    const variance = laps.reduce((sum, lap) => sum + (lap.lapTime - mean) ** 2, 0) / laps.length;
    deviations.push(Math.sqrt(variance));
  }
  return deviations;
}

export interface PaceTrend {
  /** The metric over every recent lap. */
  overall: number;
  /** Latest session's value minus the first session's; negative is an improvement. */
  change: number | null;
  /** Per-session values in recording order. */
  series: number[];
}

/** A metric over all recent laps, with how it moved from the first session to the latest. */
export function paceTrend(sessions: SessionPace[], metric: (session: SessionPace) => number | null, overall: number | null): PaceTrend | null {
  if (overall == null) return null;
  const series = sessions.map(metric).filter((value): value is number => value != null);
  return { overall, change: series.length > 1 ? series[series.length - 1] - series[0] : null, series };
}
