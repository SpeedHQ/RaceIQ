import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { SemanticLapTelemetry, SemanticReplayFrame } from "./replay"
import type { OpponentLapReference, OpponentSemanticLapTelemetry } from "./opponents";

/** Native recording samples. NaN denotes unavailable progress, never an index approximation. */
export interface SpectateSample {
  time: number;
  distance: number;
  run: number;
  values: Readonly<Record<string, unknown>>;
// keep both
  /** Visualization geometry only; never replaces canonical telemetry values. */
  scenePose?: (SpectatePose & { source: "native" | "measured" | "lap-fraction" }) | null;
  frame?: SemanticReplayFrame;
  /**
   * Every recorded reading coalesced into this instant, in arrival order, when the source published several
   * frames (e.g. AC EVO physics ticks) before its clock and pose advanced. `values` is the last of them.
   */
  inputTicks?: readonly Readonly<Record<string, unknown>>[];
}
export interface SpectateLap {
  /** Maximum interval interpolated within a continuous recorded run. */
  maximumGapSeconds?: number;
  samples: readonly SpectateSample[];
  /** Placed poses for exact frame seeks, including coalesced samples. */
  frameScenePoses?: ReadonlyMap<SemanticReplayFrame, SpectatePose | null>;
  /** Distinct F1 motion updates; telemetry samples retain every native channel update. */
  motionSamples?: readonly SpectateSample[];
  duration: number;
  distance: number;
  /** Authoritative circuit length for locating partial native opponent recordings. */
  trackLengthM?: number;
  hasProgress: boolean;
  replay: SemanticLapTelemetry | OpponentSemanticLapTelemetry;
}
export interface SpectatePose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** Recorded attitude in radians, if available. */
  pitch?: number;
  roll?: number;
}
export interface SpectateReading {
  time: number;
  distance: number | null;
  pose: SpectatePose | null;
  values: Readonly<Record<string, unknown>>;
  /** Source packet selected by playback or an exact frame seek. */
  frame?: SemanticReplayFrame;
  /** Reading overrides the ordinary samples with an explicitly selected source packet. */
  exactFrame?: boolean;
}
export interface SpectateSnapshot {
  time: number;
  duration: number;
  playing: boolean;
  speed: number;
  positionLock: boolean;
  canLock: boolean;
  seeking: boolean;
  generation: number;
  /** Explicit scrub/seek revision; stable during ordinary playback publications. */
  seekGeneration: number;
  a: SpectateReading | null;
  b: SpectateReading | null;
}

export interface SpectateSeekTransition {
  from: number;
  to: number;
  start: number;
}

export interface SpectateFrameSelection {
  side: "a" | "b";
  time: number;
  index: number;
  values: Readonly<Record<string, unknown>>;
}

/** Published state plus the clock inputs needed to sample an independent paint. */
export interface SpectatePlaybackUpdate {
  snapshot: SpectateSnapshot;
  /** Anchor and transition timestamps are in the page's performance time origin. */
  frameAnchor: number | null;
  transition: SpectateSeekTransition | null;
  selectedFrame: SpectateFrameSelection | null;
}

/** One animation driver; subscribers must not create replay clocks. */
export interface SpectateController {
  getSnapshot(): SpectateSnapshot;
  getFrameSnapshot(now: number): SpectateSnapshot;
  getPlaybackUpdate(): SpectatePlaybackUpdate;
  subscribe(listener: () => void): () => void;
  play(): void;
  pause(): void;
  scrub(time: number): void;
  seekDistance(distance: number, immediate?: boolean): void;
  seekFrame(side: "a" | "b", frameIndex: number, immediate?: boolean): void;
  setSpeed(speed: number): void;
  setPositionLock(locked: boolean): void;
  setActive(active: boolean): void;
  dispose(): void;
  sample(time: number, holdPose?: boolean): { a: SpectateReading | null; b: SpectateReading | null };
}
export interface ReplayOpponentMetadata {
  kind: "opponent";
  id: string;
  reference: Extract<OpponentLapReference, { kind: "opponent" }>;
  trackId: string;
  carId?: string;
  lapNumber: number | null;
  lapTime: number | null;
  sectorTimes?: number[];
  source?: null;
}
export interface ReplaySession {
  gameId: GameId;
  a: SpectateLap;
  b: SpectateLap | null;
  comparison: { lapA: ComparisonData["lapA"] | ReplayOpponentMetadata; lapB: ComparisonData["lapB"] | ReplayOpponentMetadata | null; traces?: ComparisonData["traces"]; timeDelta?: ComparisonData["timeDelta"] };
}
/** Compare-only session. */
export interface SpectatePair extends ReplaySession {
  comparison: ComparisonData;
  b: SpectateLap;
}
export interface SpectateSegment {
  name: string;
  type: string;
  startFrac: number;
  endFrac: number;
  number?: number;
  covers?: number[];
  group?: string;
}
