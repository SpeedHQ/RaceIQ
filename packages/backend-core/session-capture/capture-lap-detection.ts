import { logger } from "../runtime/logger";
import { PARSER_BOOTSTRAP_VERSION, type SessionCaptureRecord } from "@raceiq/capture-formats/session/framing";
import { isIRacingSessionFrame } from "@raceiq/capture-formats/iracing/source-frame";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { ServerGameAdapter } from "@raceiq/game-sdk/games/types";
import type { CapturedLap, CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { finishesLap, splitTrailingRecord } from "../db/telemetry-replay-storage";
import { applyFrameTime } from "./frame-time";
import type { ILapDetector, LapDetectorCallbacks } from "@raceiq/game-sdk/lap-detection/types";
import { iterateSessionCaptureRecordsFromSource, type SessionCaptureSource } from "./source-loader";

export type CaptureFrameRecord = Extract<SessionCaptureRecord, { kind: "frame" }>;

/** Observes owned packets and segment breaks while a capture replays. */
interface CaptureReplayObserver {
  breakSegment(): void;
  ensure(packet: TelemetryPacket): void;
  observe(packet: TelemetryPacket): void;
}

interface CaptureLapDetectionOptions {
  callbacks?: LapDetectorCallbacks;
  observer?: CaptureReplayObserver;
  /**
   * Replay the final lap's finish-line context from native-wire manifests and skip the incomplete-lap flush
   * when the capture ended on completion context.
   */
  replayCompletionTail?: boolean;
  allowLegacyFullFrames?: boolean;
  /** Called after every `batchSize` frames; returning false stops detection before the lap flush. */
  onFrameBatch?: () => Promise<boolean>;
  batchSize?: number;
  /** Every frame record, by its byte offset and any metadata-prefix offset, with its source ordinal. */
  onFrame?: (offset: number, ordinal: number) => void;
  /** Every parsed packet the owned window feeds to the detector; completion context is excluded. */
  onOwnedPacket?: (packet: TelemetryPacket) => void;
  recorder?: CaptureReplayRecorder;
}

/** Sees every stored record of a replay in order, with the parser that reads it. A returned promise is awaited. */
export interface CaptureReplayRecorder {
  /** `checkpoint` gives the parser state before this record. */
  beforeRecord(record: SessionCaptureRecord, checkpoint: () => Uint8Array | null): Promise<void> | void;
  /** Called before the detector gets the packet; `openFrame` gives the frame the parser has not closed yet. */
  afterRecord(record: SessionCaptureRecord, packet: TelemetryPacket | null, openFrame: () => TelemetryPacket | null): Promise<void> | void;
  /** A frame that the final lap file kept after the lap; it is not a record of the session. */
  completionFrame(record: CaptureFrameRecord, packet: TelemetryPacket | null, openFrame: () => TelemetryPacket | null): void;
}

interface CaptureLapDetection {
  detectorId: string;
  /**
   * Laps closed by the owned frame directly after their last frame. Releases before ordinal-fed
   * replay stored those laps with that closing frame included, so their row counts one more frame.
   */
  ownedCloseLaps: ReadonlySet<CapturedLap>;
}

function hasOrdinal(ordinals: ReadonlyMap<number, number>, target: number): boolean {
  for (const owned of ordinals.values()) {
    if (owned === target) return true;
  }
  return false;
}

function dropOrdinalsBefore(ordinals: Map<number, number>, startOrdinal: number): void {
  for (const [offset, owned] of ordinals) {
    if (owned >= startOrdinal) break;
    ordinals.delete(offset);
  }
}

/** Detector and parser state of one capture replay. An owned frame costs one await. */
class CaptureLapReplay {
  detector: ILapDetector;
  inContext = false;
  sourceOrdinal = 0;
  lastOwnedPacket: TelemetryPacket | null = null;
  unownedCompletionTail = false;
  /** See `CaptureLapDetection.ownedCloseLaps`. */
  readonly ownedCloseLaps = new Set<CapturedLap>();
  private readonly game: ServerGameAdapter;
  private readonly db: CapturingDbAdapter;
  private readonly options: CaptureLapDetectionOptions;
  private parserState: unknown;
  private segmentHasFrames = false;
  private expectsSessionContext = false;
  private startingSession = false;
  // Owned frame ordinals by byte offset since the last emitted lap start; later laps never start earlier.
  private readonly ownedOrdinals = new Map<number, number>();
  private checkedLaps = 0;

  constructor(game: ServerGameAdapter, db: CapturingDbAdapter, options: CaptureLapDetectionOptions) {
    this.game = game;
    this.db = db;
    this.options = options;
    this.detector = this.createDetector();
    this.parserState = game.createParserState?.() ?? null;
  }

  private createDetector(): ILapDetector {
    return this.game.createLapDetector({ db: this.db, bypassPacketRateFilter: true, callbacks: this.options.callbacks, logger });
  }

  /**
   * Imports start a fresh detector per segment while retaining the same
   * session. The boundary flushes the previous detector exactly as import does.
   */
  async startSegment(): Promise<void> {
    await this.detector.flushIncompleteLap?.();
    this.options.observer?.breakSegment();
    this.detector = this.createDetector();
    this.expectLapStart();
    this.parserState = this.game.createParserState?.() ?? null;
    this.segmentHasFrames = false;
    this.inContext = false;
    this.lastOwnedPacket = null;
    this.recordClosedLaps();
    this.ownedOrdinals.clear();
  }

  private expectLapStart(): void {
    this.detector.expectCompleteLapStart?.();
    this.expectsSessionContext = true;
  }

  acceptMarker(record: SessionCaptureRecord): void {
    if (record.kind === "segment-context") {
      if (!this.segmentHasFrames) this.expectLapStart();
      this.inContext = true;
    } else if (record.kind === "segment-context-end") {
      this.inContext = false;
    } else if (record.kind === "parser-bootstrap") {
      this.restoreParser(record);
      this.inContext = false;
    }
  }

  private restoreParser(record: Extract<SessionCaptureRecord, { kind: "parser-bootstrap" }>): void {
    const { game } = this;
    if (record.gameId !== game.id || record.formatVersion !== PARSER_BOOTSTRAP_VERSION) {
      throw new Error(`Parser bootstrap does not match ${game.id} capture`);
    }
    if (!game.restoreParserCheckpoint) throw new Error(`Parser checkpoint restore unavailable for ${game.id}`);
    this.parserState = game.restoreParserCheckpoint(this.parserState, record.payload);
  }

  captureCheckpoint(): Uint8Array | null {
    return this.game.captureParserCheckpoint?.(this.parserState) ?? null;
  }

  readFrame(record: CaptureFrameRecord, ordinal: number): TelemetryPacket | null {
    this.options.onFrame?.(record.offset, ordinal);
    if (record.prefixOffset !== undefined) this.options.onFrame?.(record.prefixOffset, ordinal);
    const contextOnly = this.expectsSessionContext && this.game.id === "iracing" && isIRacingSessionFrame(record.frame);
    const parsed = this.parse(record);
    const packet = contextOnly ? null : parsed;
    if (contextOnly || packet) this.expectsSessionContext = false;
    return packet;
  }

  parse({ frame, frameTimeMs }: CaptureFrameRecord): TelemetryPacket | null {
    const packet = this.game.tryParse(frame, this.parserState, frameTimeMs);
    if (packet) applyFrameTime(packet, frameTimeMs);
    return packet;
  }

  openFrame({ frameTimeMs }: CaptureFrameRecord): TelemetryPacket | null {
    const packet = this.game.openFrameSnapshot?.(this.parserState) ?? null;
    if (packet) applyFrameTime(packet, frameTimeMs);
    return packet;
  }

  /** Completion context may finish the preceding lap, but never owns source records. True when it did. */
  async feedContext(closed: TelemetryPacket | null, record: CaptureFrameRecord, ordinal: number): Promise<boolean> {
    if (!this.lastOwnedPacket) return false;
    const { own, finish } = splitTrailingRecord(this.lastOwnedPacket, closed, this.openFrame(record));
    if (own) {
      this.lastOwnedPacket = own;
      await this.detector.feed(own, undefined, ordinal);
    }
    if (!finish || !finishesLap(this.lastOwnedPacket, finish)) return false;
    this.unownedCompletionTail = true;
    await this.detector.feed(finish, undefined, ordinal);
    return true;
  }

  /** Hands back the detector's own promise. Call `afterFeed` once it has settled. */
  feedOwned(packet: TelemetryPacket, byteOffset: number, ordinal: number): Promise<void> {
    this.segmentHasFrames = true;
    this.unownedCompletionTail = false;
    this.options.onOwnedPacket?.(packet);
    this.lastOwnedPacket = packet;
    this.options.observer?.ensure(packet);
    this.ownedOrdinals.set(byteOffset, ordinal);
    this.startingSession = !this.detector.session;
    return this.detector.feed(packet, byteOffset, ordinal);
  }

  afterFeed(packet: TelemetryPacket, record: CaptureFrameRecord): void {
    if (this.startingSession) this.detector.setCurrentLapByteOffset?.(record.prefixOffset ?? record.offset);
    this.options.observer?.observe(packet);
    this.recordClosedLaps();
  }

  isBatchEnd(): boolean {
    return this.options.onFrameBatch !== undefined && this.sourceOrdinal % (this.options.batchSize ?? 256) === 0;
  }

  /** A lap can be emitted after its closing frame (Kunos waits for the reported lap time). */
  recordClosedLaps(): void {
    const { laps } = this.db;
    if (laps.length === this.checkedLaps) return;
    for (const lap of laps.slice(this.checkedLaps)) {
      const startOrdinal = lap.rawByteOffset === null ? undefined : this.ownedOrdinals.get(lap.rawByteOffset);
      if (startOrdinal === undefined) continue;
      if (hasOrdinal(this.ownedOrdinals, startOrdinal + lap.rawFrameCount)) this.ownedCloseLaps.add(lap);
      dropOrdinalsBefore(this.ownedOrdinals, startOrdinal);
    }
    this.checkedLaps = laps.length;
  }
}

async function replayMarker(record: SessionCaptureRecord, replay: CaptureLapReplay, recorder: CaptureReplayRecorder | undefined): Promise<void> {
  if (record.kind === "segment-boundary") await replay.startSegment();
  else replay.acceptMarker(record);
  await recorder?.afterRecord(record, null, () => null);
}

/** False when `onFrameBatch` stopped the replay. */
async function replayOwnedRecords(
  source: SessionCaptureSource, replay: CaptureLapReplay, options: CaptureLapDetectionOptions, tail: CaptureFrameRecord[],
): Promise<boolean> {
  const { recorder } = options;
  const checkpoint = () => replay.captureCheckpoint();
  for await (const record of iterateSessionCaptureRecordsFromSource(source, {
    strict: true,
    allowLegacyFullFrames: options.allowLegacyFullFrames,
    onCompletionTail: options.replayCompletionTail ? (frame) => { tail.push(frame); } : undefined,
  })) {
    const written = recorder?.beforeRecord(record, checkpoint);
    if (written) await written;
    if (record.kind !== "frame") {
      await replayMarker(record, replay, recorder);
      continue;
    }
    const ordinal = replay.sourceOrdinal++;
    const packet = replay.readFrame(record, ordinal);
    const recorded = recorder?.afterRecord(record, packet, () => replay.openFrame(record));
    if (recorded) await recorded;
    if (replay.inContext) {
      await replay.feedContext(packet, record, ordinal);
    } else if (packet) {
      await replay.feedOwned(packet, record.prefixOffset ?? record.offset, ordinal);
      replay.afterFeed(packet, record);
    }
    if (replay.isBatchEnd() && !(await options.onFrameBatch!())) return false;
  }
  return true;
}

/**
 * Native-wire manifests intentionally expose owned frames only. The final lap's
 * independently replayable artifact retains its real finish-line context.
 */
async function replayManifestTail(tail: readonly CaptureFrameRecord[], replay: CaptureLapReplay, recorder: CaptureReplayRecorder | undefined): Promise<void> {
  for (const record of tail) {
    const packet = replay.parse(record);
    recorder?.completionFrame(record, packet, () => replay.openFrame(record));
    if (await replay.feedContext(packet, record, replay.sourceOrdinal)) replay.sourceOrdinal++;
  }
}

/**
 * Replay a stored capture through the game's lap detector exactly as recording and import did:
 * owned frames carry their byte offset and source ordinal, completion context only closes laps.
 * Returns null when `onFrameBatch` stopped the replay.
 */
export async function detectCaptureLaps(
  source: SessionCaptureSource,
  game: ServerGameAdapter,
  db: CapturingDbAdapter,
  options: CaptureLapDetectionOptions = {},
): Promise<CaptureLapDetection | null> {
  const replay = new CaptureLapReplay(game, db, options);
  const tail: CaptureFrameRecord[] = [];
  if (!(await replayOwnedRecords(source, replay, options, tail))) return null;
  await replayManifestTail(tail, replay, options.recorder);
  if (!options.replayCompletionTail || !replay.unownedCompletionTail) await replay.detector.flushIncompleteLap?.();
  replay.recordClosedLaps();
  return { detectorId: replay.detector.detectorId, ownedCloseLaps: replay.ownedCloseLaps };
}
