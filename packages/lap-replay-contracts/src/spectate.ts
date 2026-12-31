import type { GameId } from "@raceiq/shared/games/ids";
import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { SemanticLapTelemetry, SemanticReplayFrame } from "./replay"
import type { OpponentLapReference, OpponentSemanticLapTelemetry } from "./opponents";
import type { ReplayPart, ReplayPartsResponse, ReplaySummaryResponse } from "./replay-part";

/** Native recording samples. NaN denotes unavailable progress, never an index approximation. */
export interface SpectateSample {
  time: number;
  distance: number;
  run: number;
  values: Readonly<Record<string, unknown>>;
// keep both
  /** Visualization geometry only; never replaces canonical telemetry values. */
  scenePose?: (SpectatePose & { source: "native" | "measured" | "lap-fraction" | "unplaced" }) | null;
  frame?: SemanticReplayFrame;
  /** Index of `frame` in the whole lap; only laps that load in parts have it. */
  frameIndex?: number;
  /**
   * Every recorded reading coalesced into this instant, in arrival order, when the source published several
   * frames (e.g. AC EVO physics ticks) before its clock and pose advanced. `values` is the last of them.
   */
  inputTicks?: readonly Readonly<Record<string, unknown>>[];
}
export interface LoadedReplayPart {
  /** The bytes `data` reads from; the renderer decodes its own copy. */
  buffer: ArrayBuffer;
  data: ReplayPart;
}
/** What has arrived so far of a lap that loads in parts. `parts` has one entry per part of `list`. */
export interface ReplayPartsSource {
  list: ReplayPartsResponse;
  parts: readonly (LoadedReplayPart | null)[];
  summary: ReplaySummaryResponse | null;
}
/** Continuous time in seconds that playback can cross without waiting. */
export interface SpectateStretch {
  start: number;
  end: number;
}
export interface SpectateLapParts {
  source: ReplayPartsSource;
  complete: boolean;
  stretches: readonly SpectateStretch[];
  /** Indices count over the whole lap; undefined while the frame's part is not loaded. */
  frameAt(index: number): SemanticReplayFrame | undefined;
  /** Placed pose of a frame; undefined when the lap uses its recorded positions. */
  scenePoseAt(index: number): SpectatePose | null | undefined;
}
type ReplayPartsTelemetry = Pick<SemanticLapTelemetry, "sectorTimes" | "sectorStarts"> & Partial<ReplaySummaryResponse> & { requestedSemanticIds: readonly string[] };
export interface SpectateLap {
  /** Maximum interval interpolated within a continuous recorded run. */
  maximumGapSeconds?: number;
  samples: readonly SpectateSample[];
  /** Placed poses for exact frame seeks, including coalesced samples. */
  frameScenePoses?: ReadonlyMap<SemanticReplayFrame, SpectatePose | null>;
  /** Distinct F1 motion updates; telemetry samples retain every native channel update. */
  motionSamples?: readonly SpectateSample[];
  duration: number;
  /** Metres driven over the whole lap; NaN until every part is loaded. */
  distance: number;
  /** Authoritative circuit length for locating partial native opponent recordings. */
  trackLengthM?: number;
  hasProgress: boolean;
  replay: SemanticLapTelemetry | OpponentSemanticLapTelemetry | ReplayPartsTelemetry;
  /** Present when the lap loads in parts instead of all at once. */
  parts?: SpectateLapParts;
}
/** How far loading a replay in parts has come, and what the replay asks of it. */
export interface ReplayPartsLoading {
  /** Indexes of parts that could not be loaded. */
  failedParts: readonly number[];
  summaryFailed: boolean;
  /** Tells the loader where playback stands, in seconds into the lap. */
  onCursor(seconds: number): void;
  retry(): void;
}
/** A lap prepared from one response that holds every frame. */
export interface RecordedSpectateLap extends SpectateLap {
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
  frameIndex?: number;
  /** Reading overrides the ordinary samples with an explicitly selected source packet. */
  exactFrame?: boolean;
}
export interface SpectateSnapshot {
  time: number;
  duration: number;
  playing: boolean;
  /** The cursor needs a part of the lap that is still loading; playback goes on when it arrives. */
  waiting: boolean;
  speed: number;
  positionLock: boolean;
  canLock: boolean;
  seeking: boolean;
  generation: number;
  /** Explicit scrub/seek revision; stable during ordinary playback publications. */
  seekGeneration: number;
  /** Changes when the laps behind the readings change. */
  telemetryRevision: number;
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
  /** Last second the clock may reach before it waits for more of the lap. */
  playableUntil: number;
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
