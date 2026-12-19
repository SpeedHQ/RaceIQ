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
  /** Seconds per second the gap is shrinking; negative = gap growing. Null only when direction is null. Available on lap one. */
  closingSPerS: number | null;
}

export interface LiveGapTrendCarAhead {
  /** Competitor car index as string; null when the game reports no identity. */
  carId: string | null;
  /** Gap from the player to this car, seconds, > 0. */
  gapS: number;
}

export interface LiveTrafficHazard {
  /** Competitor car index as string; null when the game reports no identity. */
  carId: string | null;
  /** Distance along track from the player to this car, metres, > 0. */
  distanceM: number;
  /** Car speed, m/s. */
  speedMps: number;
  /** "stopped": below 3 m/s on track. "slow": dramatically slower than the player. */
  kind: "stopped" | "slow";
  /** Side of the track the car sits on, in the player's direction of travel; null without a track corridor. */
  side: "left" | "centre" | "right" | null;
  /** True when the car sits inside the track edges; null without a track corridor. */
  blocking: boolean | null;
  /** Fraction (0..1) of the local track width taken by this car and the stopped cars within 30 m of it; null without a corridor. */
  coverage: number | null;
  /** Where the widest free gap is in the player's frame; "none" when it is under 3 m; null without a corridor. */
  clearSide: "left" | "centre" | "right" | "none" | null;
}

export interface LiveTrackIncident {
  /** Stable for the incident's lifetime; a new id means a new incident. */
  id: string;
  /** "crash": one car went from racing speed to stopped. "pileup": 2+ cars stopped close together. */
  kind: "crash" | "pileup";
  carCount: number;
  /** Turn label for speech, e.g. "turn 10" or "Eau Rouge"; null when the location cannot be named. */
  cornerLabel: string | null;
  /** True when the incident is on the straight after `cornerLabel` rather than in the corner itself. */
  afterCorner: boolean;
  /** Lap fraction (0..1) of the incident location; null when the location cannot be placed on the lap. */
  lapFraction: number | null;
  /** Session time the incident was first detected, ms. */
  startedAtMs: number;
  /** True when any involved car sits inside the track edges; null without a track corridor. */
  onTrack: boolean | null;
  side: "left" | "centre" | "right" | null;
  coverage: number | null;
  clearSide: "left" | "centre" | "right" | "none" | null;
}

export const RISKY_INCIDENT_COUNT = 2;
export const RISKY_TRACK_CUT_COUNT = 3;

export interface LiveRiskyCar {
  carId: string;
  /** Distinct incidents this car was involved in this session. */
  incidentCount: number;
  /** Times this car ran wide of the track edges at speed and rejoined this session. */
  trackCutCount: number;
  driverName: string | null;
  carNumber: string | null;
}

export const RISKY_DRIVER_REASONS = ["incidents", "track-cuts", "both"] as const;
export type RiskyDriverReason = (typeof RISKY_DRIVER_REASONS)[number];

export function riskyDriverReason(car: Pick<LiveRiskyCar, "incidentCount" | "trackCutCount">): RiskyDriverReason {
  const cuts = car.trackCutCount >= RISKY_TRACK_CUT_COUNT;
  if (car.incidentCount >= RISKY_INCIDENT_COUNT) return cuts ? "both" : "incidents";
  return "track-cuts";
}

export interface LiveGapTrendData {
  version: 1;
  state: "live" | "waiting";
  ahead: LiveGapTrendNeighbour | null;
  behind: LiveGapTrendNeighbour | null;
  /** Up to 3 running cars directly ahead on track, nearest first; empty when the source cannot order them. */
  carsAhead: readonly LiveGapTrendCarAhead[];
  /** On-track cars within 400 m ahead that are stopped or dramatically slower, nearest first; empty when the source cannot measure it. */
  trafficAhead: readonly LiveTrafficHazard[];
  /** Cars on the racing surface within ~2 s ahead on track, from track-map positions; 0 when unknown. */
  carsCloseAhead: number;
  /** Active incidents anywhere on track; empty when the source cannot detect them. */
  incidents: readonly LiveTrackIncident[];
  /** Cars in two or more incidents or with three or more track cuts this session; empty when the source cannot detect either. */
  riskyCars: readonly LiveRiskyCar[];
}
