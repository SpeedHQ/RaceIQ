import type { TireThresholds } from "./tire-thresholds";
import type { LiveStrategy } from "./strategy";

export interface LiveSectorData {
  sectorCount: number;
  currentSector: number;
  currentSectorTime: number;
  currentTimes: number[];
  lastTimes: number[];
  bestTimes: number[];
  lastLapTime: number;
  bestLapTime: number;
  estimatedLap: number;
  deltaToBest: number;
  deltaToLast: number;
  /** Which lap produced the active delta reference. */
  deltaReference?: "best" | "last";
}

export type LiveSegmentState = "done" | "active" | "upcoming";

export interface LiveSegmentTimingEntry {
  /** Stable within one track: segment index in curated order, as a string. */
  key: string;
  name: string;
  type: "corner" | "straight";
  /** Official turn number (corners only). */
  number?: number;
  state: LiveSegmentState;
  /** done: segment time this lap; active: elapsed since entry; upcoming: null. Seconds. */
  timeS: number | null;
  /** Same segment on the previous lap; null when that lap was not fully timed. Seconds. */
  referenceS: number | null;
  /** done: timeS vs reference; active: running delta since entry; upcoming or no reference: null. Negative = faster. */
  deltaS: number | null;
  /** Most recent completed pass of this segment: this lap once done, else the previous lap. Carries the lap's last segments across the line. */
  lastTimeS: number | null;
  /** Delta of that pass against the reference at the time it completed. */
  lastDeltaS: number | null;
}

export type LiveSegmentTiming =
  | { status: "unsupported"; reason: "no-lap-distance" | "no-segments" }
  | {
    status: "live";
    lapNumber: number;
    /** Index into `segments` of the active entry; null before the first boundary is crossed. */
    activeIndex: number | null;
    /** Previous lap time the references come from; null when that lap was not fully timed. */
    referenceLapS: number | null;
    segments: LiveSegmentTimingEntry[];
  };

export interface LivePitData {
  /** Durable per-metric provenance; null until a persisted session is available. */
  strategy?: LiveStrategy | null;
  fuelPerLap: number;
  fuelLapsRemaining: number | null;
  currentLapFuelUsed: number;
  /** Laps until worst tire hits the game's "bad health" threshold (yellow). */
  tireLapsToBad: number | null;
  /** Laps until worst tire hits 20% health (critical / near-dead). */
  tireLapsToCritical: number | null;
  /** Effective cliff/dead health thresholds per tire [FL, FR, RL, RR]. */
  tireThresholds?: [TireThresholds, TireThresholds, TireThresholds, TireThresholds];
  /** Per-tire laps to cliff and to dead, and wear rate per lap. */
  tireEstimates: {
    toCliff: [number | null, number | null, number | null, number | null]; // FL, FR, RL, RR
    toDead: [number | null, number | null, number | null, number | null];
    wearPerLap: [number, number, number, number];
  };
  /** Wear per lap from last completed lap (worst tire). */
  tireWearPerLap: number;
  pitInLaps: number | null;
  limitedBy: "fuel" | "tires" | null;
  trackLength: number;
  /** Normalized native session clock in seconds; null when absent, expired or unlimited. */
  raceTimeLeftSeconds: number | null;
  /** Laps still to be started, counting the current lap. */
  raceLapsRemaining: number | null;
  /** Which limit produced raceLapsRemaining. */
  raceLapsRemainingSource: "time" | "laps" | null;
  /** Fuel needed to finish, in the packet's fuel unit. */
  fuelToFinish: number | null;
  /** max(0, fuelToFinish - current fuel). */
  fuelToAdd: number | null;
  /** False when fuel and tyres reach the finish; null when unknown. */
  pitRequired: boolean | null;
  /** Whether estimates are from historical data or current session laps. */
  estimateSource: "history" | "session" | null;
  /** Health threshold percentages used for cliff and dead. */
  cliffPct: number;
  deadPct: number;
  // Deprecated — use tireLapsToBad
  tireLapsRemaining: number | null;
}
