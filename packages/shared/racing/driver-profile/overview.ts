import type { GameId } from "../../games/ids";

export type TrendDirection = "improving" | "declining" | "steady" | "unavailable";

export const DRIVER_TRAIT_IDS = ["braking", "trail-braking", "throttle", "consistency", "tyre-management", "racecraft"] as const;

export type DriverTraitId = (typeof DRIVER_TRAIT_IDS)[number];

export type DriverTraitUnavailableReason = "not-enough-evidence" | "not-analysed" | "unsupported-by-game";

export interface DriverTraitWindow {
  /** Integer 0-100; null when unmeasured. */
  score: number | null;
  /** Units named by `DriverTrait.sampleUnit`. */
  samples: number;
}

export interface DriverTrait {
  id: DriverTraitId;
  sampleUnit: "laps" | "sessions" | "races";
  current: DriverTraitWindow;
  previous: DriverTraitWindow;
  /** current.score - previous.score; null when either is null. */
  delta: number | null;
  /** Set exactly when current.score is null. */
  unavailableReason: DriverTraitUnavailableReason | null;
  /** Largest contributing detector in the current window. */
  topDetector: { id: string; label: string; lapsAffected: number; lapsChecked: number } | null;
}

export interface DriverProfileCareer {
  laps: number;
  drivenSeconds: number;
  /** Null when no driven track has a known length. */
  distanceMeters: number | null;
  /** Laps included in distanceMeters; below `laps` means a partial distance. */
  distanceLaps: number;
  circuits: number;
  sessions: number;
  /** Sessions not yet folded into these totals. */
  pendingSessions: number;
}

export interface DriverProfileFault {
  /** Detector id. The client owns its translated label. */
  id: string;
  trait: DriverTraitId | null;
  lapsAffected: number;
  lapsChecked: number;
  /** Median measured loss per affected lap; null when never quantified. */
  medianTimeLossS: number | null;
}

export interface DriverPaceWindow {
  paceLaps: number;
  /** Median gap to the driver's own best for the same car and track. */
  medianPacePct: number | null;
  /** Valid laps / eligible laps, 0-1. */
  cleanRate: number | null;
}

export interface DriverPaceWeek {
  from: string;
  paceLaps: number;
  medianPacePct: number | null;
}

export interface DriverPaceTrend {
  current: DriverPaceWindow;
  previous: DriverPaceWindow;
  /** Negative is faster. */
  paceDeltaPct: number | null;
  cleanRateDelta: number | null;
  paceDirection: TrendDirection;
  /** Oldest first, 7-day buckets ending at `now`, covering both windows. Empty weeks have paceLaps 0. */
  weeks: DriverPaceWeek[];
}

export interface DriverProfileOverview {
  version: 1;
  gameId: GameId;
  career: DriverProfileCareer;
  windows: {
    current: { from: string; to: string };
    previous: { from: string; to: string };
  };
  /** Both windows, except `currentAnalysedLaps`: the laps `faults` were read from. */
  coverage: { eligibleLaps: number; analysedLaps: number; currentAnalysedLaps: number };
  /** Always six, in DRIVER_TRAIT_IDS order. */
  traits: DriverTrait[];
  strength: DriverTraitId | null;
  next: DriverTraitId | null;
  /** At most five, most important first. */
  faults: DriverProfileFault[];
  pace: DriverPaceTrend;
}
