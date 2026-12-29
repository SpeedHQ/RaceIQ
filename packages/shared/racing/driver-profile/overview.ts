import type { GameId } from "../../games/ids";

export type TrendDirection = "improving" | "declining" | "steady" | "unavailable";

export const DRIVER_TRAIT_IDS = ["braking", "trail-braking", "throttle", "consistency", "tyre-management", "racecraft"] as const;

export type DriverTraitId = (typeof DRIVER_TRAIT_IDS)[number];

export type DriverTraitUnavailableReason = "not-enough-evidence" | "not-analysed" | "unsupported-by-game";

/** Detector families and score rules a trait can report; per-wheel detectors share their family's id. */
export const DRIVER_FINDING_IDS = [
  "tire-lockup", "driving-brake-traction-loss", "driving-late-braking-overshoot", "driving-coasting", "driving-brake-drag",
  "driving-downshift-over-rev", "driving-over-slowing", "driving-abs-activation",
  "driving-early-braking",
  "tire-spin", "driving-throttle-traction-loss", "driving-early-throttle", "driving-binary-throttle", "driving-throttle-micro-lifts",
  "driving-delayed-throttle-pickup", "driving-rev-limiter", "driving-traction-control-activation", "driving-unused-drs", "mech-ers-depletion",
  "driving-kerb-riding", "driving-steering-sawing", "driving-wheels-off-track", "driving-wheels-off-track-partial",
  "tire-overheat", "tire-core-overheat", "tire-wear-imbalance", "driving-understeer-scrub", "driving-oversteer-slide", "driving-counter-steer",
  "score-trail-braking", "score-consistency", "score-clean-laps", "score-racecraft",
] as const;

export type DriverFindingId = (typeof DRIVER_FINDING_IDS)[number];

export interface DriverFindingCount {
  affected: number;
  /** Units in which this finding could be measured. */
  checked: number;
}

interface FindingBase {
  id: DriverFindingId;
  /** False when the finding belongs to the trait by subject only. */
  affectsScore: boolean;
  /** False when more or fewer is neither good nor bad. */
  judged: boolean;
  /** Newest worst case of the current window; lapId null means the whole session. */
  example: { sessionId: number; lapId: number | null };
}

export type DriverTraitFinding =
  | (FindingBase & {
      kind: "count";
      unit: "laps" | "braking-zones" | "races";
      /** At least one affected. */
      current: DriverFindingCount;
      /** Null when the windows cannot be compared; zero affected means it did not happen. */
      previous: DriverFindingCount | null;
      /** Per affected lap; null when the detector never measured it. */
      medianTimeLossS: number | null;
      /** Laps 1-4 of a stint against later laps, current window only; null when too small or alike. */
      stint: { early: DriverFindingCount; later: DriverFindingCount } | null;
    })
  | (FindingBase & { kind: "spread"; currentS: number; previousS: number | null });

export interface DriverTraitWeek {
  from: string;
  score: number | null;
  samples: number;
}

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
  /** Samples needed for a score, in `sampleUnit`. */
  minimum: { score: number; week: number };
  /** More samples to drive before a score; set exactly when unavailableReason is "not-enough-evidence". */
  samplesNeeded: number | null;
  /** Same length, order and `from` as DriverPaceTrend.weeks. */
  weeks: DriverTraitWeek[];
  /** Most important first. */
  findings: DriverTraitFinding[];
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

interface DriverPaceWeek {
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
