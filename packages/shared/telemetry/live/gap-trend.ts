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
  /** Lap times of this same car; null when the source has no per-car lap timing. */
  pace: LiveLapPace | null;
  /** Absent or null when the game sends no driver names. */
  driverName?: string | null;
}

/** "native": reported by the game. "derived": timed by RaceIQ from car positions (AC Evo). */
export type LapTimeSource = "native" | "derived";

export interface LiveLapPace {
  /** Last completed lap, seconds. Null until one completed timed lap is known. */
  lastLapS: number | null;
  /** Best completed valid lap this session, seconds. Null until known. */
  bestLapS: number | null;
  /** This car's lastLapS minus the player's lastLapS; negative = this car was faster. Null when either side is null. */
  lastLapDeltaS: number | null;
  /** This car's bestLapS minus the player's bestLapS; negative = this car is faster. Null when either side is null. */
  bestLapDeltaS: number | null;
  source: LapTimeSource;
}

export interface LiveFastestLap {
  /** Competitor id in the neighbour carId space; null when the game reports no identity. */
  carId: string | null;
  name: string | null;
  lapS: number;
  isPlayer: boolean;
  /** "class": limited to the player's class in a multi-class session. "overall": single class or class unknown. */
  scope: "class" | "overall";
  source: LapTimeSource;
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
  /** Signed distance along the track from the player, metres; positive ahead, negative behind; null when unknown. */
  distanceM: number | null;
  /** Session time the incident was first detected, ms. */
  startedAtMs: number;
  /** True when any involved car sits inside the track edges; null without a track corridor. */
  onTrack: boolean | null;
  side: "left" | "centre" | "right" | null;
  coverage: number | null;
  clearSide: "left" | "centre" | "right" | "none" | null;
}

const LIVE_RISK_LEVELS = ["clean", "low", "medium", "high"] as const;
export type LiveRiskLevel = (typeof LIVE_RISK_LEVELS)[number];
type LiveFlaggedRiskLevel = Exclude<LiveRiskLevel, "clean">;

/** Clean only when the source grades risk and the car is not flagged; null when risk is unknown. */
export function carRiskLevel(
  gapTrend: LiveGapTrendData | null | undefined,
  carId: string | number | null | undefined,
): LiveRiskLevel | null {
  if (!gapTrend || carId === null || carId === undefined) return null;
  const id = String(carId);
  const flagged = gapTrend.riskyCars.find((car) => car.carId === id);
  if (flagged) return flagged.level;
  return gapTrend.riskTracked ? "clean" : null;
}

const RISK_INCIDENT_WEIGHT = 2;
const RISK_LOW_SCORE = 1;
const RISK_MEDIUM_SCORE = 3;
const RISK_HIGH_SCORE = 5;
const RISK_HIGH_INCIDENTS = 3;

export function riskLevelFor(car: Pick<LiveRiskyCar, "incidentCount" | "trackCutCount">): LiveRiskLevel {
  const score = car.incidentCount * RISK_INCIDENT_WEIGHT + car.trackCutCount;
  if (score >= RISK_HIGH_SCORE || car.incidentCount >= RISK_HIGH_INCIDENTS) return "high";
  if (score >= RISK_MEDIUM_SCORE) return "medium";
  return score >= RISK_LOW_SCORE ? "low" : "clean";
}

/** Levels the Race Engineer speaks about; low is shown but never called out. */
export const isCalloutRiskLevel = (level: LiveRiskLevel): level is "medium" | "high" => level === "medium" || level === "high";

/** A car whose values the game does not report, followed by RaceIQ from its positions. */
export interface LiveTrackedCar {
  carId: string;
  number: string | null;
  /** Signed time on track: positive when the car is ahead of the player. Whole laps between the cars are not counted. */
  gapS: number | null;
  lastLapS: number | null;
  bestLapS: number | null;
  incidents: number;
  trackCuts: number;
}

export interface LiveRiskyCar {
  carId: string;
  /** Graded from incidentCount and trackCutCount by riskLevelFor; never "clean". */
  level: LiveFlaggedRiskLevel;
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
  if (car.incidentCount > 0) return car.trackCutCount > 0 ? "both" : "incidents";
  return "track-cuts";
}

/** How the Race Engineer refers to a car that the standings board on screen shows. */
export type BoardDriver = { name: string } | { number: string };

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
  /** True when the source grades driver risk; a tracked car absent from riskyCars is "clean". False → risk unknown for every car. */
  riskTracked: boolean;
  /** Every car with at least one incident or track cut this session (level low or above); empty when untracked. */
  riskyCars: readonly LiveRiskyCar[];
  /** Player's own laps; delta fields are null. Null when the source has no lap timing. */
  playerPace: LiveLapPace | null;
  fastestLap: LiveFastestLap | null;
  /** Absent unless RaceIQ reads the standings from the screen; null for a car the board does not clearly show. */
  boardDrivers?: Readonly<Record<"ahead" | "behind", BoardDriver | null>>;
}
