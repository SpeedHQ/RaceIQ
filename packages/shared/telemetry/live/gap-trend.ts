export const GAP_TREND_WINDOW_MS = 20_000;
export const GAP_TREND_MIN_SPAN_MS = 10_000;
export const GAP_TREND_STABLE_S_PER_S = 0.0015;
export const GAP_TREND_JUMP_S = 2;

export type GapTrendDirection = "closing" | "opening" | "stable";

export interface LiveGapTrendNeighbour {
  /** Competitor car index as string; null when the game reports no neighbour identity (AC Evo). */
  carId: string | null;
  /** Current native gap, seconds, always >= 0. */
  gapS: number;
  /** Null until the sample window spans GAP_TREND_MIN_SPAN_MS. */
  direction: GapTrendDirection | null;
  /** Seconds per lap the gap is shrinking; negative = gap growing. Null when direction is null or no reference lap. */
  closingSPerLap: number | null;
}

export interface LiveGapTrendData {
  version: 1;
  state: "live" | "waiting";
  ahead: LiveGapTrendNeighbour | null;
  behind: LiveGapTrendNeighbour | null;
}
