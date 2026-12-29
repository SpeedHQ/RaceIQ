import type { GameId } from "../../games/ids";
import type { DriverProfileOverview } from "./overview";

export type CornerBuildState = "idle" | "building" | "paused" | "failed" | "unavailable";

/** Progress of the rebuildable corner store for one game. */
export interface DriverCornerBuildStatus {
  state: CornerBuildState;
  /** Sessions with at least one eligible lap and a readable recording. */
  eligibleSessions: number;
  /** Eligible sessions whose current export exists, including ones with no usable telemetry. */
  builtSessions: number;
  /** Sessions finished, including failed ones, and total in the running or last build; zero before the first. */
  run: { done: number; total: number; failed: number };
}

export interface DriverSpread {
  /** Half-open 90-day windows, same as the overview. Null below the minimum evidence. */
  current: number | null;
  previous: number | null;
}

export interface DriverTurn {
  carId: string;
  carName: string;
  trackId: string;
  trackName: string;
  cornerIndex: number;
  cornerLabel: string;
  /** Current window. */
  passes: number;
  sessions: number;
  /** Interquartile range of time spent in the turn, seconds. */
  timeSpreadS: DriverSpread;
  /** Median and interquartile range of the lowest speed, m/s. */
  minSpeedMps: DriverSpread;
  minSpeedSpreadMps: DriverSpread;
  /** Interquartile range of where the brake is released, metres. */
  brakeReleaseSpreadM: DriverSpread;
  /** Interquartile range of where the throttle is picked up, metres. */
  throttlePickupSpreadM: DriverSpread;
  /** Change in lowest speed per 30 days over all history, m/s; null without enough history. */
  minSpeedTrendMpsPer30d: number | null;
}

export interface DriverCornerAnalysis {
  version: 1;
  gameId: GameId;
  windows: DriverProfileOverview["windows"];
  /** Valid pace laps in the current window, and how many of them were measured. */
  coverage: { eligibleLaps: number; measuredLaps: number };
  /** Medians over all measured turns or laps in each window. */
  summary: {
    turnsMeasured: number;
    timeSpreadS: DriverSpread;
    /** Seconds from throttle pickup to 90% throttle. Lower is more abrupt. */
    throttleRampS: DriverSpread;
    /** Interquartile range between laps of steering movement, full locks per second. */
    steeringSpreadPerS: DriverSpread;
  };
  /** At most 10, largest current `timeSpreadS` first. */
  turns: DriverTurn[];
}
