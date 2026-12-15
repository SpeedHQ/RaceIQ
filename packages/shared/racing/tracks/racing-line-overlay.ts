import type { CornerTarget, GeneratedLine, LapCornerComparison } from "./racing-line-contract";

/** Primary lap's recorded traces feeding the coaching comparison chart. */
export interface CoachingTracePrimary {
  lapNumber: number;
  /** Lap time in seconds. */
  lapTime: number;
  /** Distance fractions 0..1 along the lap, ascending. */
  frac: ArrayLike<number>;
  speedMps: ArrayLike<number>;
  /** Brake pedal 0..1 per sample. */
  brake: ArrayLike<number>;
}

/** Labels and value formatters for the coaching comparison chart. */
export interface CoachingTraceLabels {
  title: string;
  hoverHint: string;
  speed: string;
  brake: string;
  acceleration: string;
  delta: string;
  timeLeftOnTable: string;
  suggestedLine: string;
  primaryLap: string;
  /** Speed formatted with its unit, e.g. "112 km/h". */
  formatSpeed: (metresPerSecond: number) => string;
  /** Longitudinal acceleration formatted, e.g. "1.2 m/s²". */
  formatAccel: (mps2: number) => string;
}

export interface RacingLineMapLabels {
  suggestedLine: string;
  yourLap: string;
  brake: string;
  apex: string;
  fullThrottle: string;
  map2d: string;
  map3d: string;
}

/** Suggested racing line drawn on the analyse track map while the racing-line tab is active. */
export interface RacingLineMapOverlay {
  line: GeneratedLine;
  targets: readonly CornerTarget[];
  /** Primary lap's measured key points per corner index; null while that lap's comparison is not ready. */
  primaryLap: readonly LapCornerComparison[] | null;
  selectedCorner: number | null;
  onSelectCorner: (index: number | null) => void;
  cornerLabel: (target: CornerTarget) => string;
  /** Target apex speed formatted with its unit, e.g. "112 km/h". */
  formatSpeed: (metresPerSecond: number) => string;
  labels: RacingLineMapLabels;
}
