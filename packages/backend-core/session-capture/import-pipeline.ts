import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import { beginRecordingStorageImportAfterIndexBuild, registerActiveLmuOpponentSource } from "./storage-activity";
import { existsSync, unlinkSync } from "node:fs";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapIndexPacket } from "@raceiq/shared/telemetry/lap-index";
import type { SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import type { DriverAttributionStint, GameIdentityBinding } from "@raceiq/shared/driver-attribution";
import { deleteSessionForImportRollback, enqueueSessionCaptureSplit, revokeUnreferencedLmuOpponentIndexes, updateSessionSource } from "../db/session-queries";
import { isDelayedFinishContext } from "../db/telemetry-replay-storage";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { isIRacingSessionFrame } from "@raceiq/capture-formats/iracing/source-frame";
import { PARSER_BOOTSTRAP_VERSION, SESSION_SEGMENT_BOUNDARY, SESSION_SEGMENT_CONTEXT, SESSION_SEGMENT_CONTEXT_END, type SessionImportFrame } from "@raceiq/capture-formats/session/framing";
import { applyFrameTime } from "./frame-time";
import { DirectSessionRecorderAdapter } from "./direct-recorder";
import { LiveTelemetryPipeline } from "../telemetry/live-pipeline";
import { RealDbAdapter, SparseSessionRecorderAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { NullWsAdapter, type InsertLapParams, type SessionRecorderAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { reconcileSessionResult } from "../race-results/reconcile";
import { getAMS2DiscoveredCarName, getAMS2DiscoveredTrackName } from "@raceiq/game-ams2-metadata/index";
import { registerDiscoveredCar } from "@raceiq/db/discovered-cars";
import { registerDiscoveredTrack } from "@raceiq/db/discovered-tracks";

import { countIndexSampleMaterialized, countSourceFrameScanned } from "./test-instrumentation";
import { enqueueLmuOpponentIndex } from "./lmu-opponent-index-runtime";



export interface ImportedLap {
  lapId: number;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  classification: LapClassification | null;
  carId: string;
  trackId: string;
}
export interface ImportSessionResult {
  packetCount: number;
  laps: ImportedLap[];
  sessionIds: number[];
}

/**
 * Captures import metadata while inheriting real DB lap-binding publication.
 */
export class ImportCaptureAdapter extends RealDbAdapter {
  readonly laps: ImportedLap[] = [];
  readonly sessionIds = new Set<number>();
  readonly rawFiles = new Set<string>();
  private readonly _pendingLapWrites = new Set<Promise<number>>();
  private _lapWriteFailure: unknown;
  private readonly _sessionMeta = new Map<number, { carId: string; trackId: string; gameId: GameId }>();
  private _continueSession = false;
  private readonly _sessionSource?: string;

  constructor(options: {
    notifyDriverProfile?: boolean;
    ownership?: SessionOwnership;
    sessionSource?: string;
    rollbackFiles?: Iterable<string>;
  } = {}) {
    super({ ...options, sourceOrigin: { kind: "imported" } });
    this._sessionSource = options.sessionSource;
    for (const path of options.rollbackFiles ?? []) this.rawFiles.add(path);
  }


  getDriverBindings(): Promise<{ revision: number; bindings: GameIdentityBinding[] }> {
    // Legacy files have no captured binding history. Current bindings cannot
    // retroactively identify their drivers; portable identities bypass replay.
    return Promise.resolve({ revision: 0, bindings: [] });
  }
  setSessionDriverAttribution(sessionId: number, stints: readonly DriverAttributionStint[]): Promise<void> {
    return super.setSessionDriverAttribution(sessionId, stints);
  }
  finalizeOriginalActivitySource(sessionId: number): Promise<void> {
    // The inner offline adapter cannot attest a genuine native original.
    return super.finalizeOriginalActivitySource(sessionId);
  }

  async insertSession(
    carId: string,
    trackId: string,
    gameId: GameId,
    sessionType?: string,
    versionIdentity?: TelemetryVersionIdentity,
    ownership?: SessionOwnership,
    sourceEventId?: string | null,
  ): Promise<number> {
    if (gameId === "ams2") {
      // Parsing has already read the original names. Persist once per session,
      // so offline imports have the same restart behavior as the native source.
      const carName=getAMS2DiscoveredCarName(carId), trackName=getAMS2DiscoveredTrackName(trackId);
      if(carName) await registerDiscoveredCar("ams2",carId,carName);
      if(trackName) await registerDiscoveredTrack("ams2",trackId,trackName);
    }
    if (this._continueSession) {
      this._continueSession = false;
      const sessionId = [...this.sessionIds].at(-1);
      if (sessionId === undefined) {
        throw new Error("Cannot continue import segment before a session has started");
      }
      const meta = this._sessionMeta.get(sessionId);
      if (meta && meta.gameId !== gameId) {
        throw new Error("Import segment game does not match its source session");
      }
      if (meta && (meta.carId !== carId || meta.trackId !== trackId)) {
        await super.updateSessionCarTrack(sessionId, carId, trackId);
      }
      this._sessionMeta.set(sessionId, { carId, trackId, gameId });
      if (sourceEventId) await super.fillSessionSourceEventId(sessionId, sourceEventId);
      return sessionId;
    }
    const id = await super.insertSession(carId, trackId, gameId, sessionType, versionIdentity, ownership, sourceEventId);
    this.sessionIds.add(id);
    this._sessionMeta.set(id, { carId, trackId, gameId });
    if (this._sessionSource) await updateSessionSource(id, this._sessionSource);
    return id;
  }

  continueSessionOnNextInsert(): void {
    if (this.sessionIds.size === 0) {
      throw new Error("Cannot continue import segment before a session has started");
    }
    this._continueSession = true;
  }

  insertLap(...args: InsertLapParams): Promise<number> {
    const [sessionId, lapNumber, lapTime, isValid, , , , , , , classification] = args;
    const pending = super.insertLap(...args).then((id) => {
      const meta = this._sessionMeta.get(sessionId);
      this.laps.push({
        lapId: id,
        sessionId,
        lapNumber,
        lapTime,
        isValid,
        classification,
        carId: meta?.carId ?? "",
        trackId: meta?.trackId ?? "",
      });
      return id;
    });
    this._pendingLapWrites.add(pending);
    void pending.then(
      () => this._pendingLapWrites.delete(pending),
      (error) => {
        this._pendingLapWrites.delete(pending);
        this._lapWriteFailure ??= error;
      },
    );
    return pending;
  }

  completeProvisionalLap(lapId: number, ...args: InsertLapParams): Promise<number> {
    const [, , lapTime, isValid, , , , , , , classification] = args;
    const pending = super.completeProvisionalLap(lapId, ...args).then((id) => {
      const imported = this.laps.find((lap) => lap.lapId === id);
      if (!imported) throw new Error("Retained imported provisional lap is missing");
      imported.lapTime = lapTime;
      imported.isValid = isValid;
      imported.classification = classification;
      return id;
    });
    this._pendingLapWrites.add(pending);
    void pending.then(() => this._pendingLapWrites.delete(pending), (error) => {
      this._pendingLapWrites.delete(pending);
      this._lapWriteFailure ??= error;
    });
    return pending;
  }
  async deleteLap(lapId: number): Promise<void> {
    await super.deleteLap(lapId);
    const index = this.laps.findIndex((lap) => lap.lapId === lapId);
    if (index >= 0) this.laps.splice(index, 1);
  }

  updateSessionRawFile(sessionId: number, rawFile: string, lapDetectorVersion: string, sparseCapture = false): Promise<void> {
    this.rawFiles.add(rawFile);
    return super.updateSessionRawFile(sessionId, rawFile, lapDetectorVersion, sparseCapture);
  }
  updateSessionCarTrack(sessionId: number, carId: string, trackId: string): Promise<void> {
    const existing = this._sessionMeta.get(sessionId);
    if (existing) this._sessionMeta.set(sessionId, { ...existing, carId, trackId });
    return super.updateSessionCarTrack(sessionId, carId, trackId);
  }

  async waitForPendingLapWrites(): Promise<void> {
    while (this._pendingLapWrites.size > 0) {
      await Promise.allSettled([...this._pendingLapWrites]);
    }
    if (this._lapWriteFailure) throw this._lapWriteFailure;
  }

  /**
   * Best-effort rollback for an isolated file import. The recorder must be
   * stopped before this runs so no process still owns the canonical capture.
   */
  async rollback(): Promise<string[]> {
    const indexSourcePaths = new Set<string>();
    for (const sessionId of this.sessionIds) {
      try {
        const deleted = await deleteSessionForImportRollback(sessionId);
        if (deleted.indexSourcePath) indexSourcePaths.add(deleted.indexSourcePath);
      } catch (error) {
        console.error(`[Import] Failed to delete session ${sessionId} during rollback:`, error);
      }
    }
    for (const rawFile of this.rawFiles) {
      try {
        if (existsSync(rawFile)) unlinkSync(rawFile);
      } catch (error) {
        console.error(`[Import] Failed to remove rollback file ${rawFile}:`, error);
      }
    }
    this.laps.length = 0;
    return [...indexSourcePaths];
  }
}

async function rollbackImport(
  capture: ImportCaptureAdapter,
  error: unknown,
  deferredOpponentIndexRevocations: Set<string>,
): Promise<never> {
  try {
    for (const path of await capture.rollback()) deferredOpponentIndexRevocations.add(path);
  } catch (rollbackError) {
    console.error("[Import] Rollback failed:", rollbackError);
  }
  throw error;
}


type SessionFrame = Buffer | { frame: Buffer; frameTimeMs?: number }
  | { kind: "parser-bootstrap"; gameId: GameId; formatVersion: number; payload: Buffer }
  | typeof SESSION_SEGMENT_BOUNDARY | typeof SESSION_SEGMENT_CONTEXT | typeof SESSION_SEGMENT_CONTEXT_END
  | Extract<SessionImportFrame, { kind: "metadata" }>;
type SessionFrameSource = Iterable<SessionFrame> | AsyncIterable<SessionFrame>;
type ParserBootstrapFrame = Extract<SessionFrame, { kind: "parser-bootstrap" }>;
function isParserBootstrapFrame(frame: SessionFrame): frame is ParserBootstrapFrame {
  return typeof frame === "object" && frame !== null && !Buffer.isBuffer(frame) &&
    "kind" in frame && frame.kind === "parser-bootstrap";
}

/** Tracks canonical offsets for imports without persisting derived `.bin` bytes. */
export class ImportSourceRecorder implements SessionRecorderAdapter {
  private activeState = false;
  private started = false;
  private currentEpoch = 0;
  private readonly sourcePath: string;

  constructor(sourcePath: string) {
    this.sourcePath = sourcePath;
  }

  get active(): boolean { return this.activeState; }
  get path(): string | null { return this.activeState ? this.sourcePath : null; }
  get epoch(): number { return this.currentEpoch; }
  start(_gameId: GameId): void {
    if (this.started) throw new Error("Import source cannot be started more than once");
    this.started = true;
    this.activeState = true;
    this.currentEpoch++;
  }
  writeMetaFrame(): void {}
  writeRecord(_frame: Buffer): void {}
  writeRawCaptureBytes(_bytes: Buffer): void {}
  writeSegmentBoundary(): void {}
  getCurrentByteOffset(): number { return 0; }
  flush(): void {}
  async stop(): Promise<void> { this.activeState = false; }
}


export interface ImportSessionOptions {
  /** Roll back the imported session and capture when no complete lap exists. */
  requireLaps?: boolean;
  /** Opt out of background profile generation for offline imports such as seeds. */
  notifyDriverProfile?: boolean;
  enqueueCaptureSplits?: boolean;
  /** Ownership classification applied to every created session. */
  ownership?: SessionOwnership;
  /** Recorder used to persist the source representation. */
  recorder?: SessionRecorderAdapter;
  /** Source marker stamped on created sessions before reconciliation. */
  sessionSource?: string;
  /** Files owned by this import and removed if any import phase fails. */
  rollbackFiles?: Iterable<string>;
  /** Source-specific metadata persisted transactionally before reconciliation. */
  onImportedLaps?: (laps: readonly ImportedLap[]) => Promise<void>;
  /** Import-only LMU retention state; never modifies the saved live-session preference. */
  opponentRetention?: "retained" | "removed" | "not-recorded";
}


type ImportItemSource<T> = Iterable<T> | AsyncIterable<T>;
type ImportItemHandler<T> = (
  item: T,
  packetIndex: number,
  pipeline: LiveTelemetryPipeline,
  capture: Pick<ImportCaptureAdapter, "sessionIds" | "continueSessionOnNextInsert">,
) => Promise<boolean>;

async function importTelemetrySource<T>(
  source: ImportItemSource<T>,
  gameId: GameId,
  options: ImportSessionOptions,
  processItem: ImportItemHandler<T>,
): Promise<ImportSessionResult> {
  const deferredOpponentIndexRevocations = new Set<string>();
  let releaseImportOpponentSource: (() => void) | null = null;
  let releaseStorageImport: (() => void) | null = null;
  try {
    releaseStorageImport = await beginRecordingStorageImportAfterIndexBuild();
  const db = new ImportCaptureAdapter({
    notifyDriverProfile: options.notifyDriverProfile,
    ownership: options.ownership,
    sessionSource: options.sessionSource,
    rollbackFiles: options.rollbackFiles,
  });
  const recorder = options.recorder ?? (options.opponentRetention
    ? new DirectSessionRecorderAdapter(options.ownership, {
      opponentRetentionOverride: options.opponentRetention,
      deferOpponentIndexEnqueue: true,
      writerOptions: { maxQueuedBytes: 16 * 1024 * 1024 + 12 },
    })
    : new SparseSessionRecorderAdapter(options.ownership, {}, "offline"));
  const pipeline = new LiveTelemetryPipeline(db, new NullWsAdapter(), {
    bypassPacketRateFilter: true,
    enqueueSessionCaptureSplits: false,
    racingLineMarkers: false,
    recorder,
  });

  let packetCount = 0;
  let failure: unknown;
  let finalizedOpponentSourcePath: string | null = null;

  try {
    for await (const item of source) {
      if (await processItem(item, packetCount, pipeline, db)) packetCount++;
      if (options.opponentRetention) await pipeline.drainSessionRecorderWrites();
    }
    await pipeline.flushIncompleteLap();
    await db.waitForPendingLapWrites();
  } catch (error) {
    failure = error;
  } finally {
    try {
      if (gameId === "lmu" && options.opponentRetention === "retained" && recorder.path) {
        finalizedOpponentSourcePath = recorder.path;
        releaseImportOpponentSource = registerActiveLmuOpponentSource(recorder.path, "import");
      }
      await pipeline.flushSessionRecorder();
      await pipeline.finalizeCurrentSession();
    } catch (error) {
      failure ??= error;
    }
  }

  if (failure) await rollbackImport(db, failure, deferredOpponentIndexRevocations);
  if (options.requireLaps && db.laps.length === 0) {
    await rollbackImport(
      db,
      new Error("No complete, importable laps were found"),
      deferredOpponentIndexRevocations,
    );
  }

  try {
    await options.onImportedLaps?.(db.laps);
    for (const sessionId of db.sessionIds) {
      await reconcileSessionResult(sessionId, gameId);
    }
    await pipeline.finalizeDashboardCaptureFacts([...db.sessionIds]);
  } catch (error) {
    await rollbackImport(db, error, deferredOpponentIndexRevocations);
  }
  if (options.enqueueCaptureSplits !== false) {
    for (const sessionId of db.sessionIds) await enqueueSessionCaptureSplit(sessionId);
  }
  if (finalizedOpponentSourcePath) {
    releaseImportOpponentSource?.();
    releaseImportOpponentSource = null;
    releaseStorageImport?.();
    releaseStorageImport = null;
    enqueueLmuOpponentIndex(finalizedOpponentSourcePath);
  }

  return {
    packetCount,
    laps: db.laps,
    sessionIds: [...db.sessionIds],
  };
  } finally {
    releaseImportOpponentSource?.();
    releaseStorageImport?.();
    if (gameId === "lmu" && deferredOpponentIndexRevocations.size > 0) {
      try {
        await revokeUnreferencedLmuOpponentIndexes([...deferredOpponentIndexRevocations]);
      } catch (error) {
        console.error("[Import] Failed to revoke opponent indexes after rollback:", error);
      }
    }
  }
}

/**
 * Feed any canonical raw-frame stream through an isolated parser + pipeline.
 * The pipeline recorder persists the source representation supplied by the caller,
 * while parser and lap detection operate on canonical frames in memory.
 */
export function importSessionFrames(
  frames: SessionFrameSource,
  gameId: GameId,
  options: ImportSessionOptions = {},
): Promise<ImportSessionResult> {
  return importTelemetrySource(frames, gameId, options, createFrameReplay(gameId));
}

export function createFrameReplay(gameId: GameId): ImportItemHandler<SessionFrame> {
  const serverGame = getServerGame(gameId);
  let state: unknown = serverGame.createParserState?.() ?? null;
  let expectsSessionContext = gameId === "iracing";
  let completeLapStart = false;
  let inParserContext = false;
let capturePrefixes: Buffer[] = [];
  let parserContextRecords: Buffer[] = [];
  let lastOwnedPacket: LapIndexPacket | null = null;
  let sourceSequence = 0;
  return async (sourceFrame, _packetIndex, pipeline, capture) => {
      countSourceFrameScanned();
      if (sourceFrame === SESSION_SEGMENT_BOUNDARY) {
        if (capture.sessionIds.size > 0) {
          await pipeline.flushIncompleteLap();
          capture.continueSessionOnNextInsert();
          pipeline.beginSessionSegment();
        }
        pipeline.expectCompleteLapStart();
        state = serverGame.createParserState?.() ?? null;
        expectsSessionContext = gameId === "iracing";
        completeLapStart = true;
        inParserContext = false;
capturePrefixes = [];
        parserContextRecords = [];
        lastOwnedPacket = null;
        return false;
      }
      if (sourceFrame === SESSION_SEGMENT_CONTEXT) {
        if (lastOwnedPacket === null) pipeline.expectCompleteLapStart();
        inParserContext = true;
        return false;
      }
      if (sourceFrame === SESSION_SEGMENT_CONTEXT_END) {
        inParserContext = false;
        pipeline.recordSessionContextRecords(parserContextRecords);
        parserContextRecords = [];
        return false;
      }
      if (typeof sourceFrame === "object" && !Buffer.isBuffer(sourceFrame) && "kind" in sourceFrame && sourceFrame.kind === "metadata") {
        (inParserContext ? parserContextRecords : capturePrefixes).push(sourceFrame.bytes);
        return false;
      }
      if (isParserBootstrapFrame(sourceFrame)) {
        if (sourceFrame.gameId !== gameId || sourceFrame.formatVersion !== PARSER_BOOTSTRAP_VERSION) {
          throw new Error("Parser bootstrap does not match imported game");
        }
        if (!serverGame.restoreParserCheckpoint) {
          throw new Error(`Parser checkpoint restore unavailable for ${gameId}`);
        }
        state = serverGame.restoreParserCheckpoint(state, sourceFrame.payload);
        pipeline.recordParserBootstrap(sourceFrame.gameId, sourceFrame.payload, completeLapStart);
        inParserContext = false;
        expectsSessionContext = false;
        completeLapStart = false;
        return false;
      }
      const frameTimeMs = Buffer.isBuffer(sourceFrame) ? undefined : sourceFrame.frameTimeMs;
      const frame = Buffer.isBuffer(sourceFrame) ? sourceFrame : sourceFrame.frame;
      if (inParserContext) {
        const packet = lastOwnedPacket
          ? serverGame.tryParseLapIndex(frame, state)
          : (serverGame.tryParse(frame, state), null);
        pipeline.recordSessionContextFrame(frame, false, frameTimeMs);
        // Trailing context can complete detection, but is persisted outside the owned window.
        if (lastOwnedPacket && packet &&
            (packet.LapNumber > lastOwnedPacket.LapNumber || isDelayedFinishContext(lastOwnedPacket, packet))) {
          applyFrameTime(packet, frameTimeMs);
          await pipeline.processLapIndexPacket(packet, undefined, frameTimeMs);
        }
        return false;
      }
      if (completeLapStart && expectsSessionContext && isIRacingSessionFrame(frame)) {
        serverGame.tryParse(frame, state);
        pipeline.recordSessionContextFrame(frame, completeLapStart, frameTimeMs);
        expectsSessionContext = false;
        completeLapStart = false;
        return false;
      }
      expectsSessionContext = false;
      if (serverGame.isSessionEndFrame?.(frame)) {
        await pipeline.finalizeCurrentSession();
        return false;
      }
      pipeline.captureParserSource({ gameId, sequence: sourceSequence++, frame, locator: null, deferCapture: capturePrefixes.length > 0,
        ...(frameTimeMs === undefined ? {} : { timestampMs: frameTimeMs }) });
      const packet = serverGame.tryParseLapIndex(frame, state);
      if (!packet) {
        if (completeLapStart) pipeline.recordSessionContextFrame(frame, true, frameTimeMs);
        return false;
      }
      completeLapStart = false;
      lastOwnedPacket = packet;
      applyFrameTime(packet, frameTimeMs);
      countIndexSampleMaterialized();
      const prefixes = capturePrefixes;
      capturePrefixes = [];
      await pipeline.processLapIndexPacket(packet, prefixes.length > 0 ? {
        frame,
        capturePrefixRecords: () => prefixes,
        acknowledgeRecorded: () => {},
      } : frame, frameTimeMs);
      return true;
    };
}

export function importSessionPackets(
  packets: ImportItemSource<TelemetryPacket>,
  gameId: GameId,
  options: ImportSessionOptions = {},
): Promise<ImportSessionResult> {
  return importTelemetrySource(
    packets,
    gameId,
    options,
    async (packet, packetIndex, pipeline) => {
      await pipeline.processPacket(packet, { rawOffset: packetIndex });
      return true;
    },
  );
}

