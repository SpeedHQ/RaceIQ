import { compareVersions, validate } from "compare-versions";

export const LEADERBOARD_GAME_IDS: ReadonlySet<string> = new Set(["ac-evo"]);

/** Places a leaderboard shows, also when it combines several cars. */
export const LEADERBOARD_PLACES = 30;

export interface LeaderboardTrack {
  trackId: string;
  name: string;
  layout: string;
  drivers: number;
}

export interface LeaderboardCar {
  id: string;
  name: string;
  class: string;
  imageUrl: string | null;
}

export interface LeaderboardLap {
  lapId: string;
  driver: { userId: string; displayName: string };
  lapTimeMs: number;
  acceptedAt: string;
  gameVersion: string | null;
  car: LeaderboardCar;
}

/** Above zero when `a` is the newer game version. A version we cannot read counts as the oldest. */
function compareGameVersions(a: string | null, b: string | null): number {
  const known = (version: string | null) => version && validate(version) ? version : "0";
  return compareVersions(known(a), known(b));
}

export type RankedLap = LeaderboardLap & { rank: number };

/** Every driver's best lap among the chosen cars, fastest first. On equal times the newer game version ranks first, then the earlier lap. */
export function rankLaps(laps: readonly LeaderboardLap[], filter: { carClass?: string; carId?: string }): RankedLap[] {
  const seen = new Set<string>();
  return laps
    .filter((lap) => (!filter.carClass || lap.car.class === filter.carClass) && (!filter.carId || lap.car.id === filter.carId))
    .sort((a, b) => a.lapTimeMs - b.lapTimeMs || compareGameVersions(b.gameVersion, a.gameVersion) || a.acceptedAt.localeCompare(b.acceptedAt) || a.lapId.localeCompare(b.lapId))
    .filter((lap) => !seen.has(lap.driver.userId) && seen.add(lap.driver.userId))
    .map((lap, index) => ({ ...lap, rank: index + 1 }));
}
