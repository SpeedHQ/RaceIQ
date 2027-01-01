import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { GameAdapter } from "@raceiq/shared/games/types";
import type { LiveRunRoute } from "@raceiq/shared/telemetry/live/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapDetectorFactory } from "../lap-detection/types";
import type { LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";
import type { LapIndexPacket } from "@raceiq/shared/telemetry/lap-index";

export interface ImportedPacketWindow { offset: number; count: number }
export interface ImportedTelemetryRow {
  packet: TelemetryPacket;
  nativeValues: Readonly<Record<string, unknown>>;
}
/** Server-only runtime behavior owned by each game implementation. */
interface ServerGameRuntimePolicy {
  /** Pit strategy behavior and history seeding strategy. */
  pit: {
    /** Seed fuel history from prior sessions for this game. */
    seedFuelFromHistory: boolean;
    /** Seed tire-wear history from prior sessions for this game. */
    seedTireWearFromHistory: boolean;
    /** Use distance-based tire-wear curves when enough completed laps exist. */
    useDistanceBasedWearCurves: boolean;
  };

  /** Override packet BestLap from session detector state when native field is weak. */
  bestLapFromSession: boolean;

  /** Per-pipeline tracker of the route the player is driving, shown in the live header. */
  createLiveRunRouteTracker?: () => (packet: TelemetryPacket) => LiveRunRoute | null;
}

interface CarSetupRange { min: number; max: number; step: number }
interface FixedSetupRange { status: "fixed" }
export type SetupRange = CarSetupRange | FixedSetupRange | null;

/** Game-owned per-car setup ranges, addressed by slug or display name. */
export interface SetupRangeProvider {
  forCar(carModel: string): Record<string, SetupRange> | null;
}

/** Server-only extensions for game adapters — parsing, AI prompts. */
export interface ServerGameAdapter extends GameAdapter {
  /** Runtime policy knobs for server-side packet processors. */
  runtime: ServerGameRuntimePolicy;

  /** Quick check: does this buffer belong to this game? */
  canHandle(buf: Buffer): boolean;

  /** Native menu/end frames can terminate a session without a driving packet. */
  isSessionEndFrame?(buf: Buffer): boolean;

  /**
   * Parse a UDP buffer into a TelemetryPacket.
   * Return null if the packet should be skipped (e.g. paused).
   * `state` is the per-game parser state from createParserState().
   */
  tryParse(buf: Buffer, state: unknown, timestampMs?: number): TelemetryPacket | null;

  /** Parse only detector-facing fields for canonical metadata/index scans. */
  tryParseLapIndex(buf: Buffer, state: unknown, timestampMs?: number): LapIndexPacket | null;

  /**
   * Native source channels the live schema reads beyond the normalized packet,
   * snapshotted from parser `state` right after `tryParse` produced a packet.
   */
  liveNativeValues?(state: unknown): Readonly<Record<string, unknown>> | undefined;

  /** Every native source channel of the newest frame, for occasional queries rather than each packet. */
  readNativeValues?(state: unknown): Readonly<Record<string, unknown>> | undefined;

  /** Advance state without constructing a full live telemetry packet. */
  primeParserState(buf: Buffer, state: unknown): void;
  /**
   * For games that send one frame in several datagrams: the frame still being received, as far as it is known.
   * Does not change `state`. The single record kept after a lap can be the first datagram of a frame, and it
   * must still show the finished lap.
   */
  openFrameSnapshot?(state: unknown): TelemetryPacket | null;

  /** Create per-game parser state (e.g. F1's multi-packet accumulator). null = stateless. */
  createParserState(): unknown;
  /** Encode compact parser state for independent replay of a later frame window. */
  captureParserCheckpoint?(state: unknown): Uint8Array | null;

  /** Restore parser state from a game-owned checkpoint payload. */
  restoreParserCheckpoint?(state: unknown, payload: Uint8Array): unknown;

  /**
   * Like `restoreParserCheckpoint`, but keeps the driver evidence of the checkpoint with its original observation times.
   * Only for reading back or cutting the recording it was taken from, never for recording or proving who drove.
   */
  resumeParserCheckpoint?(state: unknown, payload: Uint8Array): unknown;

  /** Invalidate only active-driver freshness, preserving unrelated parser state. */
  invalidateDriverEvidence?(state: unknown): void;

  /** Decode an original imported file without converting it into a BIN capture. */
  iterateImportedSource?(path: string, window?: ImportedPacketWindow): AsyncIterable<ImportedTelemetryRow>;

  /**
   * True only when parser state is stateless/frame-local and an empty checkpoint
   * is an exact pre-frame initialization. Stateful parsers need checkpoint codecs.
   */
  readonly parserStateIsFrameLocal?: boolean;

  /** Race results carry the game's own grid position, not one inferred from telemetry. */
  readonly hasNativeGridPosition?: boolean;

  /** AI analyst system prompt for this game */
  aiSystemPrompt: string;

  /** Build game-specific context for AI prompt (e.g. F1 DRS/ERS data) */
  buildAiContext?(packets: TelemetryPacket[]): string;

  /** Process names to check if this game is running (e.g. ["acc.exe"]) */
  processNames?: string[];

  /** Factory that creates the lap detector implementation for this game. */
  createLapDetector: LapDetectorFactory;

  /** Game-owned lap rules shared by live detection and replay; omitted = default policy. */
  lapPolicy?: LapDetectorPolicy;

  /**
   * Candidate directories (in preference order) where this game stores user
   * setup files, given the user's home dir. First existing one wins; the
   * first entry is created if none exist. Omit for games with no setup files
   * (e.g. f1-2025, whose setups only exist as telemetry snapshots).
   */
  getSetupsDirCandidates?(home: string): string[];

  /** Game-owned per-car setup ranges narrowing the shared rule table; omitted when the game ships none. */
  setupRanges?: SetupRangeProvider;

  /** Game-owned track geometry; omitted when the game ships none. */
  trackGeometry?: TrackGeometryProvider;
}

export interface TrackRouteSegments {
  segments: NamedSegment[];
  totalDist?: number;
  source?: "route";
}

export interface TrackOutlineDetails {
  points: Point[];
  closed: boolean;
  /** Points share the telemetry world frame, so the live map plots the car by position instead of lap fraction. */
  recorded: boolean;
  source: "free-roam-route" | "bundled" | "none";
}

interface TrackOutlineMap {
  points: Point[];
  labels: (Point & { text: string })[];
  pitLines: { kind: "pit-road" | "merge-line"; points: Point[] }[];
  startFinishAligned: boolean;
  forwardDirectionKnown: boolean;
  ribbonEdges: { leftEdge: Point[]; rightEdge: Point[] } | null;
}

export interface TrackGeometry {
  leftEdge: Point[];
  rightEdge: Point[];
  centerLine: Point[] | null;
  pitLane: Point[] | null;
  raceLine: Point[] | null;
  additionalSections?: TrackBoundary["additionalSections"];
}

/** Game-owned track geometry source; coordinates are returned exactly as the game's assets hold them. */
export interface TrackGeometryProvider {
  boundaries(trackId: string, options?: { routeId?: string }): TrackGeometry | null;
  outline(trackId: string, options?: { routeId?: string; sharedName?: string }): Point[] | null;
  raceLine(trackId: string): Point[] | null;
  altitude?(trackId: string): number[] | null;
  /** Bundled reference centre line for the catalogue map and corner detection; defers to `outline` when absent. */
  referenceOutline?(trackId: string): Point[] | null;
  /** Authoritative lap length for catalogue-shared segment fractions. */
  sharedSegmentLengthMeters?(trackId: string): number | null;
  /** Lap fraction where the lap start of the catalogue-shared segments falls on this track; 0 when absent. */
  sharedSegmentOffset?(trackId: string): number;
  /** Game-published sector split fractions and lap length; `null` when the catalogue does not know the track. */
  sectorBoundaries?(trackId: string): { s1End: number; s2End: number; trackLength: number } | null;
  /** Corner/straight segments of a game-defined route on this map; `undefined` when the track has no routes. */
  routeSegments?(trackId: string, routeId: string | undefined): TrackRouteSegments | undefined;
  /**
   * Game-specific outline resolution with open/closed semantics. `undefined` defers to `outline`;
   * `null` means the game has no outline for this request.
   */
  outlineDetails?(trackId: string, options?: { routeId?: string }): TrackOutlineDetails | null | undefined;
  /** Published map asset (labels, pit lines, ribbon edges) resolved asynchronously. */
  map?(trackId: string): Promise<TrackOutlineMap | null>;
}
