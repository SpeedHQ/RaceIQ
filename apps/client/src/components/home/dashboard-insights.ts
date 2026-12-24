import type { DashboardResponse } from "@raceiq/shared/racing/sessions/dashboard";
import type { SessionRecap } from "@raceiq/shared/racing/sessions/types";

const SECTOR_ROUNDING_SEC = 0.05;

/** The best lap's sectors against the driver's fastest on this track and car. Null when there is nothing real to compare. */
export function sectorGaps({ sectors, theoretical, lapsValid }: Pick<SessionRecap, "sectors" | "theoretical" | "lapsValid">) {
  if (!sectors || !theoretical) return null;
  if (lapsValid < 2 && sectors.every(({ allTimeBestSec }) => allTimeBestSec === null)) return null;
  // The recap stands in session bests when the best lap has no full sector times; the unexplained lap time gives it away.
  const matchesSessionBests = sectors.every(({ bestLapSec, sessionBestSec }) => bestLapSec === sessionBestSec);
  if (matchesSessionBests && theoretical.deltaToBestSec > SECTOR_ROUNDING_SEC) return null;
  const gaps = sectors.map(({ index, status, bestLapSec, sessionBestSec, allTimeBestSec }) => {
    const fastestSec = Math.min(sessionBestSec, allTimeBestSec ?? sessionBestSec);
    return { index, status, bestLapSec, fastestSec, gapSec: bestLapSec - fastestSec };
  });
  return {
    sectors: gaps,
    totalSec: gaps.reduce((sum, { gapSec }) => sum + gapSec, 0),
    bestSectorsSec: gaps.reduce((sum, { fastestSec }) => sum + fastestSec, 0),
  };
}

/** Recap sparkline excludes pit-cycle laps; untimed rows are not scored. */
export function sessionCleanDrivingScore(laps: readonly { lapTimeSec: number; isValid: boolean }[]) {
  let clean = 0;
  let completed = 0;
  for (const lap of laps) {
    if (!Number.isFinite(lap.lapTimeSec) || lap.lapTimeSec <= 0) continue;
    completed++;
    if (lap.isValid) clean++;
  }
  return { clean, completed, score: completed > 0 ? Math.round(clean * 100 / completed) : null };
}

const TREND_POINTS = 12;
/** Clean share of the driven days, oldest first, with neighbouring days pooled when the period has more than fit. */
export function cleanLapTrend(calendar: DashboardResponse["calendar"]): number[] {
  const driven = calendar.filter((bucket) => bucket.positiveLaps > 0);
  const size = Math.max(1, Math.ceil(driven.length / TREND_POINTS));
  return Array.from({ length: Math.ceil(driven.length / size) }, (_, index) => {
    let valid = 0;
    let total = 0;
    for (const bucket of driven.slice(index * size, (index + 1) * size)) {
      valid += bucket.validLaps;
      total += bucket.positiveLaps;
    }
    return valid / total;
  });
}
