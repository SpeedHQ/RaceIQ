import { createHash, randomUUID, type Hash } from "node:crypto";
import { rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { Schema } from "effect";
import { ChunkSchema, ManifestSchema, MAX_CANDIDATE_SUFFIX_FRAMES, TRAILING_CONTEXT_GAME_IDS, type Chunk, type Manifest } from "@raceiq/capture-splitting";
import { encodeFrameLength, encodeMetaFrame, encodeParserBootstrapFrame, encodeSegmentBoundaryFrame, encodeSegmentContextEndFrame, encodeSegmentContextFrame, encodeSparseCaptureFormatFrame, iterateSessionCaptureRecords, META_FRAME_BYTES } from "@raceiq/capture-formats/session/framing";
import { PreopenedFileWriter, type PreopenedFileInfo, type PreopenedFileWriterOptions } from "@raceiq/capture-formats/session/preopened-file-writer";
import { captureFailurePath } from "./capture-failure";
import { persistCaptureManifest } from "./manifest-persistence";
import { SparseCaptureEncoder } from "@raceiq/capture-formats/session/sparse-recorder";
import { getLMUPartitionSourceLength, LMUPartitionContextCache, partitionLMUSourceFrame } from "@raceiq/capture-formats/lmu/partition";
import { omitF1MotionPlatformChannels } from "@raceiq/capture-formats/f1-2025/stored-frame";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { DetectorOwnershipTransition } from "@raceiq/telemetry-core/processor/ordinal-engine";
import { materializeParserInitializationPlan, type ParserReplayLocator } from "../games/packet-dispatch";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { and, eq } from "drizzle-orm";
import { resolveRecordingGameDirectory } from "@raceiq/runtime-config/recording-directory";
import type { PersistedLapBinding } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { NO_LAP_SNAPSHOTS, type LiveLapSnapshot, type LiveLapSnapshots, SparseSessionRecorderAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { timestampForFilename } from "@raceiq/game-sdk/session-capture/filename";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { registerActiveLmuOpponentSource } from "./storage-activity";
import { getRemoteLivePipeline } from "../telemetry/remote-live-pipeline";

type LapAttributionRow = Pick<typeof laps.$inferSelect, "sourceClockDomain" | "sourceLapStartMs" | "sourceLapEndMs" | "driverAttribution" | "driverAttributionStints">;
type OriginalSessionIdentity = Pick<typeof sessions.$inferSelect, "originalActivityId" | "ownerUserId" | "originalSourceRevision" | "nativeCaptureOrigin">;

interface DirectCaptureRecordingOptions {
  writerOptions?: PreopenedFileWriterOptions;
  recordLmuOpponents?: boolean;
  opponentRetentionOverride?: "retained" | "removed" | "not-recorded";
  deferOpponentIndexEnqueue?: boolean;
  preparedLap?: (binding: PersistedLapBinding, sourceFrameStart: number) => void;
}
type Owner = { binding?: PersistedLapBinding; startOrdinal: number; count: number; trailing: number; finalized: boolean; abandoned: boolean; ownedByteOffset: number; lapNumber: number | null; complete: boolean; nextLapOffset: number | null };
type Part = { info: PreopenedFileInfo; encoder: SparseCaptureEncoder | null; localOffset: number; prefixBytes: number; records: number; firstOrdinal: number; sourceStart: number; sourceEnd: number; kind: "lap" | "auxiliary"; owner?: Owner; bootstrapHash?: string; firstTimestamp?: number; lastTimestamp?: number; trailingContextFrameCount?: number; retainedBoundarySuccessor?: Part; closed?: boolean; chunkId?: string };
type FrameRef = { frame: Buffer; timestamp?: number; start: number; end: number; ordinal: number; localOffset: number; capturePrefixes?: readonly Buffer[]; captureContext?: () => readonly Buffer[]; captureContextRecords?: readonly Buffer[]; prefixRecordCount?: number };
type PendingFinalizedClosure = { owner: Owner; lastFrameOrdinal: number; lastFrameAs: "record" | "context" };
type OwnershipWindow = NonNullable<DetectorOwnershipTransition["window"]>;
type OwnedWindow = { ordinal: number; window: OwnershipWindow };
type PendingCandidate = { frame: FrameRef; window: OwnershipWindow; locator: ParserReplayLocator | null; suffix: FrameRef[] };
type DirectCaptureStopTestBarrier = (point: "before-writer-close" | "before-final-seal" | "index-enqueued" | "index-skipped-non-lmu" | "index-skipped-retention" | "index-skipped-companion-failure" | "index-skipped-deferred", detail?: string) => Promise<void> | void;
let directCaptureStopTestBarrier: DirectCaptureStopTestBarrier | null = null;
export function setDirectCaptureStopTestBarrierForTest(barrier: DirectCaptureStopTestBarrier | null): () => void {
  const previous = directCaptureStopTestBarrier;
  directCaptureStopTestBarrier = barrier;
  return () => { if (directCaptureStopTestBarrier === barrier) directCaptureStopTestBarrier = previous; };
}

async function waitAtDirectCaptureStopTestBarrier(point: Parameters<DirectCaptureStopTestBarrier>[0], detail?: string): Promise<void> {
  await directCaptureStopTestBarrier?.(point, detail);
}

function endsWindow(kind: DetectorOwnershipTransition["kind"]): boolean {
  return kind === "window-finalized" || kind === "final-incomplete" || kind === "window-abandoned";
}

/** Whether the part's own chunk can go into the manifest. */
function isPublishable(part: Part): boolean {
  return !!part.closed && (!part.owner || part.owner.abandoned || (part.owner.finalized && !!part.owner.binding));
}

function assertSameFinalizedWindow(owned: OwnedWindow, owner: Owner, window: OwnershipWindow, startOffset: number): void {
  if (owner.count !== window.frameCount || owner.trailing !== window.trailingContextFrameCount ||
      owned.window.status !== window.status || owned.window.lapNumber !== window.lapNumber ||
      (window.startOrdinal !== null && window.startOrdinal !== owned.ordinal)) {
    throw new Error(`Conflicting RaceRoom finalized ownership at ${startOffset}`);
  }
}

const openRecordings = new Map<number, DirectCaptureRecording>();

/** Waits out a finalizing capture. Returns false while the session is still being recorded. */
export async function awaitSessionCaptureClosed(sessionId: number): Promise<boolean> {
  const recording = openRecordings.get(sessionId);
  if (!recording) return getRemoteLivePipeline()?.awaitSessionCaptureClosed(sessionId) ?? true;
  if (!recording.retiring) return false;
  await recording.stopped;
  return true;
}

export class DirectCaptureRecording {
  readonly ready: Promise<void>;
  readonly sourcePath: string;
  sourceBytes = META_FRAME_BYTES;
  sourceRecordCount = 0;
  private nativeFrameCount = 0;
  private readonly writer: PreopenedFileWriter;
  private readonly recordLmuOpponents: boolean;
  private readonly opponentRetentionOverride: DirectCaptureRecordingOptions["opponentRetentionOverride"];
  private readonly deferOpponentIndexEnqueue: boolean;
  private readonly releaseActiveOpponentSource: (() => void) | null;
  private readonly companionWriter: PreopenedFileWriter | null;
  private readonly companionEncoder: SparseCaptureEncoder | null;
  private readonly companionDigest: Hash | null;
  private partitionCache?: LMUPartitionContextCache;
  private companionRecordCount = 0;
  private companionFirstKey: { sessionKey: string; captureSequence: string } | null = null;
  private companionLastKey: { sessionKey: string; captureSequence: string } | null = null;
  private companionDescriptor: Manifest["opponentCompanion"];
  private readonly gameId: GameId;
  private readonly manifestPath: string;
  private readonly parts = new Map<string, Part>();
  private current: Part;
  private closedLapPart: Part | null = null;
  private lastFrame: FrameRef | null = null;
  private pendingFinalizedClosure: PendingFinalizedClosure | null = null;
  private pendingCandidate: PendingCandidate | null = null;
  private readonly windows = new Map<number, OwnedWindow>();
  private readonly ignoredUncapturedWindows = new Set<string>();
  private readonly bindings = new Map<number, PersistedLapBinding>();
  private readonly publishedLapIds = new Set<number>();
  private readonly preparedLap: DirectCaptureRecordingOptions["preparedLap"];
  private readonly manifestRevision = randomUUID();
  private manifest: Manifest;
  private persistedManifest: Manifest;
  private startupTask: Promise<void> | null = null;
  private publicationTask: Promise<void> | null = null;
  private publicationRequested = false;
  private stopTask: Promise<void> | null = null;
  private sessionId: number | null = null;
  private sourceRegistered: Promise<void> = Promise.resolve();
  private notify: (event: Record<string, unknown>) => void = () => {};
  private failure: Error | null = null;
  private companionFailure: Error | null = null;
  private closing = false;
  retiring = false;
  private markStopped!: () => void;
  readonly stopped = new Promise<void>((resolveStopped) => { this.markStopped = resolveStopped; });
  private sealed = false;
  get queuedBytes(): number { return this.writer.queuedBytes + (this.companionWriter?.queuedBytes ?? 0); }
  get standbyReady(): boolean { return this.writer.standbyReady; }
  async waitForStandby(): Promise<void> { await this.writer.standbyOpened; }
  async drainWrites(): Promise<void> {
    await Promise.all([
      this.writer.drainQueued(),
      this.companionFailure ? undefined : this.companionWriter?.drainQueued().catch((error) => this.failCompanion(error)),
    ]);
    if (this.failure) throw this.failure;
  }
  get isSealed(): boolean { return this.sealed; }
  get hasFailed(): boolean { return this.failure !== null; }
  get error(): Error | null { return this.failure; }
  get path(): string { return this.sourcePath; }
  get active(): boolean { return !this.closing && !this.sealed && !this.failure; }
  get sourceOrdinal(): number | undefined { return this.nativeFrameCount ? this.nativeFrameCount - 1 : undefined; }
  get sourceRevision(): string { return this.manifestRevision; }
  get rotationCount(): number { return this.parts.size - 1; }
  /** Reads state only: no flush, wait or lock. */
  lapSnapshots(): LiveLapSnapshots {
    if (!this.active || this.retiring) return NO_LAP_SNAPSHOTS;
    const owner = this.current.owner;
    if (owner?.finalized) return { active: null, closed: this.lapSnapshot(this.current) };
    return {
      active: owner ? this.lapSnapshot(this.current) : null,
      closed: this.closedLapPart ? this.lapSnapshot(this.closedLapPart) : null,
    };
  }
  private lapSnapshot(part: Part): LiveLapSnapshot | null {
    const owner = part.owner;
    if (!owner || owner.abandoned || owner.lapNumber === null || this.sessionId === null) return null;
    if (owner.binding && this.publishedLapIds.has(owner.binding.lapId)) return null;
    const writtenBytes = part.closed ? part.info.byteLength : this.writer.writtenBytes(part.info.id);
    if (writtenBytes === null) return null;
    const candidate = part === this.current ? this.pendingCandidate?.frame : undefined;
    return {
      path: part.info.path, gameId: this.gameId, sessionId: this.sessionId, lapNumber: owner.lapNumber,
      ownedByteOffset: owner.ownedByteOffset, writtenBytes,
      candidateStartLocalOffset: owner.nextLapOffset ?? (candidate && candidate.ordinal > owner.startOrdinal ? candidate.localOffset : null),
      ownedFrameCount: owner.finalized ? owner.count : null, complete: owner.complete,
    };
  }
  isLapReady(lapId: number): boolean { return this.publishedLapIds.has(lapId); }
  private get recordsTrailingContext(): boolean { return TRAILING_CONTEXT_GAME_IDS.has(this.gameId); }

  constructor(gameId: GameId, directory: string, manifestPath: string, options: DirectCaptureRecordingOptions = {}) {
    this.gameId = gameId; this.manifestPath = manifestPath; this.sourcePath = manifestPath;
    this.opponentRetentionOverride = options.opponentRetentionOverride;
    this.preparedLap = options.preparedLap;
    this.deferOpponentIndexEnqueue = options.deferOpponentIndexEnqueue ?? false;
    this.releaseActiveOpponentSource = gameId === "lmu"
      ? registerActiveLmuOpponentSource(manifestPath, this.deferOpponentIndexEnqueue ? "import" : "live")
      : null;
    this.recordLmuOpponents = gameId === "lmu" && (options.opponentRetentionOverride === "retained" || (
      options.opponentRetentionOverride === undefined && options.recordLmuOpponents !== false
    ));
    const onClosed = options.writerOptions?.onClosed;
    const onFailure = options.writerOptions?.onFailure;
    this.writer = new PreopenedFileWriter(directory, { ...options.writerOptions,
      onClosed: async (info) => { try { await this.closed(info); } finally { await onClosed?.(info); } },
      onFailure: (error) => { try { onFailure?.(error); } finally { this.fail(error); } },
    });
    this.companionWriter = this.recordLmuOpponents
      ? new PreopenedFileWriter(directory, {
        ...(options.writerOptions?.maxRetiringFiles === undefined ? {} : { maxRetiringFiles: options.writerOptions.maxRetiringFiles }),
        ...(options.writerOptions?.maxQueuedBytes === undefined ? {} : { maxQueuedBytes: options.writerOptions.maxQueuedBytes }),
        ...(options.writerOptions?.maxBatchBytes === undefined ? {} : { maxBatchBytes: options.writerOptions.maxBatchBytes }),
        onFailure: (error) => this.failCompanion(error),
      })
      : null;
    this.companionEncoder = this.companionWriter ? new SparseCaptureEncoder("lmu") : null;
    this.companionDigest = this.companionWriter ? createHash("sha256") : null;
    if (this.companionWriter) this.partitionCache = new LMUPartitionContextCache();
    this.current = this.part(this.writer.active, 0, this.sourceBytes, "auxiliary");
    this.parts.set(this.current.info.id, this.current);
    this.ready = this.writer.ready;
    if (this.companionWriter) {
      void this.companionWriter.ready.catch((error) => this.failCompanion(error));
      const companionHeader = Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame()]);
      try { this.appendCompanionBytes(companionHeader); }
      catch (error) { this.failCompanion(error); }
      this.companionDescriptor = {
        file: basename(this.companionWriter.active.path), codecVersion: 1, byteLength: this.companionWriter.active.byteLength,
        sha256: "", frameKeyStart: null, frameKeyEnd: null,
        committedPrefix: { byteLength: 0, recordCount: 0 },
      };
    }
    this.manifest = Schema.decodeSync(ManifestSchema)({
      version: 3, gameId, sourceRevision: this.manifestRevision, sourceByteLength: META_FRAME_BYTES,
      sourceRecordCount: 0, sourceCoordinates: "native-wire-v1",
      ...(gameId === "lmu" ? { opponentRetention: options.opponentRetentionOverride ?? (this.recordLmuOpponents ? "retained" : "not-recorded") } : {}),
      ...(this.companionDescriptor ? { opponentCompanion: this.companionDescriptor } : {}),
      chunks: [],
    });
    this.persistedManifest = this.manifest;
    const header = Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame()]);
    this.append(header);
    this.current.prefixBytes = header.length;
    void this.ready.catch((error) => this.fail(error));
  }

  attachSession(sessionId: number, sourceRegistered: Promise<void>, notify: (event: Record<string, unknown>) => void): void {
    this.sessionId = sessionId; this.sourceRegistered = sourceRegistered; this.notify = notify;
    openRecordings.set(sessionId, this);
    this.startupTask = this.ready.then(() => sourceRegistered).then(async () => {
      const snapshot = await this.buildManifestSnapshot();
      await persistCaptureManifest(this.manifestPath, snapshot);
      this.persistedManifest = snapshot;
      if (!this.preparedLap) {
        const updated = await withDatabaseWrite(() => db.update(sessions).set({ rawFile: this.manifestPath, captureManifestFile: this.manifestPath, captureLayoutVersion: 1, captureArchiveFile: null }).where(eq(sessions.id, sessionId)).run());
        if (updated.rowsAffected !== 1) throw new Error(`Session ${sessionId} changed before direct capture publication`);
      }
      await this.publishReady(snapshot);
    }).catch((error) => this.fail(error));
  }
  bindLap(binding: PersistedLapBinding): void {
    if (binding.sessionId !== this.sessionId || this.failure) return;
    this.bindings.set(binding.startByteOffset, binding);
    const ordinal = this.windows.get(binding.startByteOffset)?.ordinal;
    let closedBinding = false;
    if (ordinal !== undefined) {
      for (const part of this.parts.values()) {
        if (part.owner?.startOrdinal !== ordinal) continue;
        part.owner.binding = binding;
        closedBinding ||= !!part.closed;
      }
    }
    if (ordinal !== undefined) this.bindings.delete(binding.startByteOffset);
    if (closedBinding) this.schedulePublication();
  }
  invalidateLap(lapId: number): void {
    for (const [offset, binding] of this.bindings) if (binding.lapId === lapId) this.bindings.delete(offset);
    let closedBinding = false;
    for (const part of this.parts.values()) {
      if (part.owner?.binding?.lapId !== lapId) continue;
      part.owner.binding = undefined;
      if (this.closedLapPart === part) this.closedLapPart = null;
      closedBinding ||= !!part.closed;
    }
    if (closedBinding) this.schedulePublication();
  }
  fail(value: unknown): void {
    if (this.failure) return;
    this.failure = value instanceof Error ? value : new Error(String(value));
    console.error(`[DirectCapture] Recording of session ${this.sessionId} failed:`, this.failure);
    this.notify({ type: "recording-failed", sessionId: this.sessionId, error: this.failure.message });
  }
  private failCompanion(value: unknown): void {
    if (this.companionFailure) return;
    this.companionFailure = value instanceof Error ? value : new Error(String(value));
    const info = this.companionWriter?.active;
    if (info) this.companionDescriptor = {
      file: basename(info.path), codecVersion: 1, byteLength: info.byteLength, sha256: "",
      frameKeyStart: this.companionFirstKey, frameKeyEnd: this.companionLastKey,
      committedPrefix: { byteLength: 0, recordCount: 0 },
    };
    this.notify({ type: "opponent-recording-failed", sessionId: this.sessionId, error: this.companionFailure.message });
    this.schedulePublication();
  }

  processTransitions(transitions: readonly DetectorOwnershipTransition[], locator: ParserReplayLocator | null): void {
    if (!this.active || transitions.length === 0) return;
    try { if (this.applyTransitions(transitions, locator)) this.schedulePublication(); }
    catch (error) { this.fail(error); }
  }

  /** Returns whether a part whose file is already closed changed. */
  private applyTransitions(transitions: readonly DetectorOwnershipTransition[], locator: ParserReplayLocator | null): boolean {
    let changedClosedPart = false;
    let lapEnded = false;
    let finalIncomplete = false;
    this.resolvePendingFinalizedClosure();
    for (const { kind, window } of transitions) {
      if (window?.startOffset == null) continue;
      if (!endsWindow(kind)) this.applyWindowStart(kind, window, window.startOffset, locator);
      else if (!this.ignoredUncapturedWindows.delete(`${window.startOffset}:${window.startOrdinal}`)) {
        if (this.endWindow(kind, window, window.startOffset)) changedClosedPart = true;
        if (this.endsLapPart(kind)) {
          lapEnded = true;
          finalIncomplete ||= kind === "final-incomplete";
        }
      }
    }
    if (lapEnded) this.closeFinalizedLapPart(locator, finalIncomplete);
    return changedClosedPart;
  }

  private endsLapPart(kind: DetectorOwnershipTransition["kind"]): boolean {
    return kind === "window-finalized" || (kind === "final-incomplete" && this.gameId === "raceroom");
  }

  private applyWindowStart(kind: DetectorOwnershipTransition["kind"], window: OwnershipWindow, startOffset: number, locator: ParserReplayLocator | null): void {
    if (kind === "candidate-start") this.holdCandidate(window, startOffset, locator);
    else if (kind === "window-start") this.startWindow(window, startOffset, locator);
  }

  /** Returns whether a part whose file is already closed changed. */
  private endWindow(kind: DetectorOwnershipTransition["kind"], window: OwnershipWindow, startOffset: number): boolean {
    return kind === "window-abandoned"
      ? this.abandonWindow(startOffset)
      : this.finalizeWindow(window, startOffset, kind === "window-finalized");
  }

  private holdCandidate(window: OwnershipWindow, startOffset: number, locator: ParserReplayLocator | null): void {
    if (this.pendingCandidate || this.lastFrame?.start !== startOffset) return;
    this.lastFrame.captureContextRecords ??= this.lastFrame.captureContext?.();
    this.pendingCandidate = { frame: this.lastFrame, window, locator, suffix: [this.lastFrame] };
  }

  private startWindow(window: OwnershipWindow, startOffset: number, locator: ParserReplayLocator | null): void {
    const known = this.windows.get(startOffset);
    if (known) {
      this.updateKnownWindow(known, window);
      return;
    }
    const candidate = this.candidateAt(startOffset);
    const ordinal = candidate ? candidate.frame.ordinal : this.ordinalAt(startOffset);
    if (ordinal === null) throw new Error(`Ownership start offset ${startOffset} is not a captured native frame`);
    if (window.startOrdinal !== null && window.startOrdinal !== ordinal) {
      this.ignoreUncapturedWindow(window.startOrdinal, startOffset, ordinal);
      return;
    }
    if (candidate) this.rotateToCandidate(candidate, startOffset, ordinal);
    else if (this.hasRecordsBefore(startOffset)) this.rotateToLastFrame(startOffset, locator, ordinal);
    this.claimCurrentPart(window, startOffset, ordinal);
  }

  private updateKnownWindow(known: OwnedWindow, window: OwnershipWindow): void {
    if (window.startOrdinal !== null && window.startOrdinal !== known.ordinal) throw new Error("Ownership promotion changed source ordinal");
    known.window = window;
    if (this.current.owner?.startOrdinal === known.ordinal) this.current.owner.lapNumber = window.lapNumber;
  }

  private candidateAt(startOffset: number): PendingCandidate | null {
    return this.pendingCandidate?.frame.start === startOffset ? this.pendingCandidate : null;
  }

  private ignoreUncapturedWindow(startOrdinal: number, startOffset: number, capturedOrdinal: number): void {
    const startsAfterLastFrame = startOrdinal === this.nativeFrameCount
      && this.lastFrame?.start === startOffset && capturedOrdinal === this.lastFrame.ordinal;
    if (!startsAfterLastFrame) throw new Error("Ownership start ordinal does not match captured native frame");
    this.ignoredUncapturedWindows.add(`${startOffset}:${startOrdinal}`);
  }

  private rotateToCandidate(candidate: PendingCandidate, startOffset: number, ordinal: number): void {
    const suffix = candidate.suffix;
    const movedRecords = suffix.reduce((count, frame, index) => count + 1 + (index === 0 ? 0 : frame.prefixRecordCount ?? 0), 0);
    const predecessor = this.raceRoomAuxiliaryPart();
    if (predecessor && predecessor.records > movedRecords && suffix.length !== 1) {
      throw new Error("RaceRoom auxiliary promotion requires a single boundary frame");
    }
    this.current.records -= movedRecords;
    if (this.recordsTrailingContext) this.current.trailingContextFrameCount = suffix.length;
    const owner = this.current.owner;
    if (owner) {
      owner.trailing = Math.max(owner.trailing, suffix.length);
      if (!owner.finalized) owner.count = Math.max(0, owner.count - suffix.length);
    }
    this.current.sourceEnd = startOffset;
    this.lastFrame = candidate.frame;
    this.rotate(startOffset, candidate.locator, ordinal, "record", suffix.length === 1 ? predecessor : undefined);
    for (let index = 1; index < suffix.length; index++) this.appendStoredFrame(suffix[index]!);
    this.pendingCandidate = null;
  }

  private hasRecordsBefore(startOffset: number): boolean {
    if (this.current.records <= 0) return false;
    return this.recordsTrailingContext ? this.current.sourceStart < startOffset : this.windows.size > 0;
  }

  private rotateToLastFrame(startOffset: number, locator: ParserReplayLocator | null, ordinal: number): void {
    if (this.recordsTrailingContext) this.current.trailingContextFrameCount = 1;
    if (this.current.owner && !this.current.owner.abandoned) this.current.owner.trailing = 1;
    const predecessor = this.raceRoomAuxiliaryPart();
    this.current.records--;
    this.current.sourceEnd = startOffset;
    this.rotate(startOffset, locator, ordinal, "record", predecessor);
  }

  /** RaceRoom keeps a copy of the lap's opening frame at the end of the auxiliary part before it. */
  private raceRoomAuxiliaryPart(): Part | undefined {
    return this.gameId === "raceroom" && !this.current.owner ? this.current : undefined;
  }

  private claimCurrentPart(window: OwnershipWindow, startOffset: number, ordinal: number): void {
    if (this.pendingCandidate && this.pendingCandidate.frame.start < startOffset) this.pendingCandidate = null;
    const binding = this.bindings.get(startOffset);
    this.current.owner ??= { binding, startOrdinal: ordinal, count: 1, trailing: 0, finalized: false, abandoned: false, ownedByteOffset: this.lastFrame!.localOffset, lapNumber: window.lapNumber, complete: false, nextLapOffset: null };
    this.current.owner.lapNumber = window.lapNumber;
    this.current.owner.binding ??= binding;
    this.bindings.delete(startOffset);
    this.windows.set(startOffset, { ordinal, window });
  }

  private finalizeWindow(window: OwnershipWindow, startOffset: number, complete: boolean): boolean {
    const owned = this.windows.get(startOffset);
    if (!owned) throw new Error(`Authoritative ownership lacks recorded start ${startOffset}`);
    const part = [...this.parts.values()].find((item) => item.owner?.startOrdinal === owned.ordinal);
    if (!part?.owner) throw new Error(`Authoritative ownership lacks recording part ${startOffset}`);
    if (this.gameId === "raceroom") {
      if (part.owner.finalized) {
        assertSameFinalizedWindow(owned, part.owner, window, startOffset);
        return false;
      }
      owned.window = window;
    }
    part.owner.count = window.frameCount; part.owner.trailing = Math.max(part.owner.trailing, window.trailingContextFrameCount); part.owner.finalized = true;
    part.owner.lapNumber = window.lapNumber; part.owner.complete = complete;
    return !!part.closed;
  }

  private abandonWindow(startOffset: number): boolean {
    if (this.candidateAt(startOffset)) {
      this.pendingCandidate = null;
      return false;
    }
    let changedClosedPart = false;
    const abandoned = this.windows.get(startOffset);
    for (const part of this.parts.values()) {
      if (!part.owner || part.owner.startOrdinal !== abandoned?.ordinal) continue;
      if (this.recordsTrailingContext) {
        part.trailingContextFrameCount = Math.max(part.trailingContextFrameCount ?? 0, part.owner.trailing);
      }
      part.owner.abandoned = true; part.owner = undefined; part.kind = "auxiliary";
      changedClosedPart ||= !!part.closed;
    }
    this.bindings.delete(startOffset);
    this.windows.delete(startOffset);
    return changedClosedPart;
  }

  writeMetaFrame(): void {}
  withoutUnstoredChannels(frame: Buffer): Buffer {
    return this.gameId === "f1-2025" ? omitF1MotionPlatformChannels(frame) : frame;
  }
  writeRecord(frame: Buffer, timestamp?: number): void {
    this.resolvePendingFinalizedClosure();
    const version = this.gameId === "lmu" && frame.length >= 10 ? frame.readUInt16LE(8) : 0;
    const partition = this.gameId === "lmu" ? partitionLMUSourceFrame(frame, this.recordLmuOpponents && !this.companionFailure, this.partitionCache) : null;
    if (this.gameId === "lmu" && (version === 2 || version === 3) && !partition) {
      const error = new Error("LMU source frame cannot be safely partitioned");
      this.fail(error);
      throw error;
    }
    if (this.recordLmuOpponents && version === 5) {
      const error = new Error("Cannot retain opponents from an already-partitioned LMU source frame");
      this.fail(error);
      throw error;
    }
    const storedFrame = partition?.primary ?? this.withoutUnstoredChannels(frame);
    if (this.recordLmuOpponents && partition?.companion) this.appendCompanionFrame(partition.companion, partition.frameKey, timestamp);
    const start = this.sourceBytes;
    const localOffset = this.current.localOffset;
    const encoded = this.current.encoder!.encode(storedFrame, localOffset);
    this.append(Buffer.concat([encodeFrameLength(encoded.length, timestamp), encoded]));
    const sourceLength = getLMUPartitionSourceLength(storedFrame) ?? storedFrame.length;
    const end = start + encodeFrameLength(sourceLength, timestamp).length + sourceLength;
    const ordinal = this.nativeFrameCount++;
    this.sourceRecordCount++; this.current.records++; this.current.sourceEnd = end;
    if (this.current.records === 1) this.current.sourceStart = start;
    this.current.firstTimestamp ??= timestamp; this.current.lastTimestamp = timestamp;
    if (this.current.owner && !this.current.owner.finalized) this.current.owner.count++;
    this.lastFrame = { frame: storedFrame, timestamp, start, end, ordinal, localOffset };
    this.sourceBytes = end;
    if (this.pendingCandidate && ordinal > this.pendingCandidate.frame.ordinal) {
      this.pendingCandidate.suffix.push(this.lastFrame);
      if (this.pendingCandidate.suffix.length > MAX_CANDIDATE_SUFFIX_FRAMES) {
        if (this.pendingCandidate.window.holdForResolution) {
          const error = new Error("Preparation candidate exceeded retained source record limit");
          this.fail(error);
          throw error;
        }
        // Speculative starts can be wrong. Their frames are already in the
        // current source part, so only the in-memory suffix expires.
        this.pendingCandidate = null;
      }
    }
  }
  private appendCompanionBytes(bytes: Buffer): void {
    this.companionWriter!.appendOwned(bytes);
    this.companionDigest!.update(bytes);
  }
  private appendCompanionFrame(companion: Buffer, key: { sessionKey: string; captureSequence: string } | undefined, timestamp?: number): void {
    if (this.companionFailure || !this.companionWriter || !this.companionEncoder) return;
    try {
      const localOffset = this.companionWriter.active.byteLength;
      const encoded = this.companionEncoder.encode(companion, localOffset);
      this.appendCompanionBytes(Buffer.concat([encodeFrameLength(encoded.length, timestamp), encoded]));
      this.companionRecordCount++;
      if (key) {
        const value = { sessionKey: key.sessionKey, captureSequence: key.captureSequence };
        this.companionFirstKey ??= value;
        this.companionLastKey = value;
      }
      this.companionDescriptor = {
        file: basename(this.companionWriter.active.path), codecVersion: 1,
        byteLength: this.companionWriter.active.byteLength, sha256: "",
        frameKeyStart: this.companionFirstKey, frameKeyEnd: this.companionLastKey,
        committedPrefix: { byteLength: 0, recordCount: 0 },
      };
    } catch (error) { this.failCompanion(error); }
  }
  writeRawCaptureBytes(bytes: Buffer): void {
    this.resolvePendingFinalizedClosure();
    if (this.gameId !== "lmu") {
      this.append(bytes);
      for (const record of iterateSessionCaptureRecords(bytes, 0, { strict: true })) {
        if (!("bytes" in record)) this.current.encoder!.reset();
        if (record.kind === "parser-bootstrap") this.current.bootstrapHash = createHash("sha256").update(record.payload).digest("hex");
        const start = this.sourceBytes;
        const timestamp = record.kind === "frame" && "frameTimeMs" in record ? record.frameTimeMs : undefined;
        const wireLength = record.kind === "frame"
          ? encodeFrameLength(record.frame.length, timestamp).length + record.frame.length
          : record.endOffset - record.offset;
        this.sourceBytes += wireLength; this.sourceRecordCount++; this.current.records++;
        if (this.current.records === 1) this.current.sourceStart = start;
        this.current.sourceEnd = this.sourceBytes;
        if (record.kind === "frame") {
          this.current.firstTimestamp ??= timestamp;
          this.current.lastTimestamp = timestamp;
        }
      }
      return;
    }
    this.current.encoder!.reset();
    for (const record of iterateSessionCaptureRecords(bytes, 0, { strict: true })) {
      const original = bytes.subarray(record.offset, record.endOffset);
      const start = this.sourceBytes;
      let wireLength = record.endOffset - record.offset;
      if (record.kind === "frame") {
        const version = record.frame.length >= 10 ? record.frame.readUInt16LE(8) : 0;
        const partition = partitionLMUSourceFrame(record.frame, this.recordLmuOpponents && !this.companionFailure, this.partitionCache);
        if ((version === 2 || version === 3) && !partition) throw new Error("LMU raw context frame cannot be safely partitioned");
        if (this.recordLmuOpponents && partition?.companion) this.appendCompanionFrame(partition.companion, partition.frameKey, record.frameTimeMs);
        const primary = partition?.primary ?? record.frame;
        const encoded = this.current.encoder!.encode(primary, this.current.localOffset);
        this.append(Buffer.concat([encodeFrameLength(encoded.length, record.frameTimeMs), encoded]));
        const sourceLength = getLMUPartitionSourceLength(primary) ?? record.frame.length;
        wireLength = encodeFrameLength(sourceLength, record.frameTimeMs).length + sourceLength;
        this.current.firstTimestamp ??= record.frameTimeMs;
        this.current.lastTimestamp = record.frameTimeMs;
      } else {
        if (record.kind === "parser-bootstrap") this.current.bootstrapHash = createHash("sha256").update(record.payload).digest("hex");
        if (!("bytes" in record)) this.current.encoder!.reset();
        this.append(original);
      }
      this.sourceBytes += wireLength; this.sourceRecordCount++; this.current.records++;
      if (this.current.records === 1) this.current.sourceStart = start;
      this.current.sourceEnd = this.sourceBytes;
    }
  }
  writePrefixedRecord(frame: Buffer, timestamp: number | undefined, prefixes: readonly Buffer[], context?: () => readonly Buffer[]): number {
    const recordsBefore = this.sourceRecordCount;
    for (const prefix of prefixes) this.writeRawCaptureBytes(prefix);
    const prefixRecordCount = this.sourceRecordCount - recordsBefore;
    const offset = this.sourceBytes;
    this.writeRecord(frame, timestamp);
    this.lastFrame!.capturePrefixes = prefixes;
    this.lastFrame!.captureContext = context;
    this.lastFrame!.prefixRecordCount = prefixRecordCount;
    return offset;
  }
  writeSegmentBoundary(): void { this.writeRawCaptureBytes(encodeSegmentBoundaryFrame()); }
  requestFullCheckpoint(): void {
    this.current.encoder!.requestCheckpoint();
    this.companionEncoder?.requestCheckpoint();
  }
  getCurrentByteOffset(): number { return this.sourceBytes; }
  flush(): void {
    this.writer.flush();
    if (!this.companionFailure) {
      try { this.companionWriter?.flush(); }
      catch (error) { this.failCompanion(error); }
    }
  }

  stop(sourceClosed = false): Promise<void> {
    if (!this.stopTask) {
      this.retiring = true;
      this.partitionCache = undefined;
      this.stopTask = this.stopImpl(sourceClosed).finally(() => {
        if (this.sessionId !== null) openRecordings.delete(this.sessionId);
        this.markStopped();
        this.releaseActiveOpponentSource?.();
      });
    }
    return this.stopTask;
  }
  private async stopImpl(sourceClosed: boolean): Promise<void> {
    this.closing = true;
    try { await this.ready; } catch (error) { this.fail(error); }
    await this.startupTask;
    try {
      if (this.pendingFinalizedClosure?.lastFrameAs === "record") await this.waitForStandby();
      this.finalizePendingClosureForStop();
    } catch (error) { this.fail(error); }
    await waitAtDirectCaptureStopTestBarrier("before-writer-close");
    this.writer.flush();
    try { await this.writer.close(); } catch (error) { this.fail(error); }
    if (this.companionWriter) {
      try {
        await this.companionWriter.close();
        if (!this.companionFailure) {
          const info = this.companionWriter.active;
          this.companionDescriptor = {
            file: basename(info.path), codecVersion: 1, byteLength: info.byteLength, sha256: this.companionDigest!.digest("hex"),
            frameKeyStart: this.companionFirstKey, frameKeyEnd: this.companionLastKey,
            committedPrefix: { byteLength: info.byteLength, recordCount: this.companionRecordCount },
          };
        }
      } catch (error) { this.failCompanion(error); }
    }
    if (!this.failure) {
      this.schedulePublication();
      while (this.publicationTask) await this.publicationTask;
      if ([...this.parts.values()].some((part) => part.owner && !part.owner.abandoned && (!part.owner.finalized || !part.owner.binding))) {
        this.fail(new Error("Direct capture stopped with unresolved ownership or lap binding"));
      }
    }
    this.lastFrame = null;
    if (this.failure) {
      if (this.gameId === "raceroom") await this.writeRaceRoomFailureInventory(this.failure);
      throw this.failure;
    }
    await waitAtDirectCaptureStopTestBarrier("before-final-seal");
    const finalSnapshot = await this.buildManifestSnapshot(sourceClosed);
    if (finalSnapshot.sourceByteLength !== this.sourceBytes || finalSnapshot.sourceRecordCount !== this.sourceRecordCount) {
      const error = new Error("Closed capture does not cover the complete original source");
      this.fail(error);
      throw error;
    }
    await persistCaptureManifest(this.manifestPath, finalSnapshot);
    this.persistedManifest = finalSnapshot;
    this.sealed = true;
    if (this.gameId !== "lmu") {
      await waitAtDirectCaptureStopTestBarrier("index-skipped-non-lmu");
    } else if (this.manifest.opponentRetention !== "retained") {
      await waitAtDirectCaptureStopTestBarrier("index-skipped-retention");
    } else if (this.companionFailure) {
      await waitAtDirectCaptureStopTestBarrier("index-skipped-companion-failure", this.companionFailure.message);
    } else if (this.deferOpponentIndexEnqueue) {
      await waitAtDirectCaptureStopTestBarrier("index-skipped-deferred");
    } else {
      (await import("./lmu-opponent-index-runtime")).enqueueLmuOpponentIndex(this.manifestPath);
      await waitAtDirectCaptureStopTestBarrier("index-enqueued");
    }
  }

  /** Lists the parts of a failed recording, so its bytes stay recoverable and cleanup leaves them alone. */
  private async writeRaceRoomFailureInventory(failure: Error): Promise<void> {
    try {
      await writeFile(captureFailurePath(this.manifestPath), JSON.stringify({
        sourceRevision: this.manifestRevision, sessionId: this.sessionId, error: failure.message,
        parts: [...this.parts.values()].map(part => ({
          path: basename(part.info.path), sourceStart: part.sourceStart, sourceEnd: part.sourceEnd,
          firstOrdinal: part.firstOrdinal, recordCount: part.records, sourceRecordByteOffset: part.prefixBytes,
          queuedByteLength: part.info.byteLength, closed: !!part.closed, owner: part.owner,
          boundarySuccessor: part.retainedBoundarySuccessor && basename(part.retainedBoundarySuccessor.info.path),
        })),
      }, null, 2), { flag: "wx" });
    } catch (error) { console.error("[RaceRoom] Failed to write capture recovery inventory", error); }
  }

  /**
   * A lap that ends without a following lap start (a finished free-roam run, a car reset) would otherwise stay in
   * the open part until the next run or the session stops, so its replay never becomes ready.
   */
  private closeFinalizedLapPart(locator: ParserReplayLocator | null, finalIncomplete: boolean): void {
    const owner = this.current.owner;
    const frame = this.lastFrame;
    if (!owner?.finalized || owner.abandoned || !frame) return;
    if (!locator && this.gameId !== "lmu" && this.gameId !== "raceroom") return;
    const lastFrameIsTrailing = owner.trailing > 0;
    const lastOwnedOrdinal = owner.startOrdinal + owner.count - (lastFrameIsTrailing ? 0 : 1);
    if (frame.ordinal !== lastOwnedOrdinal) {
      // Frames already written past the finalized ownership boundary cannot be
      // split out of the active part without rewriting its artifact.
      if (finalIncomplete) {
        this.fail(new Error(`RaceRoom finalized ownership ends at ordinal ${lastOwnedOrdinal} but ${frame.ordinal - owner.startOrdinal + 1} frames were already captured`));
      }
      return;
    }
    if (this.pendingCandidate && !(lastFrameIsTrailing && this.pendingCandidate.frame.start === frame.start)) return;
    const lastFrameAs = lastFrameIsTrailing ? "record" : "context";
    if (this.gameId === "raceroom") this.pendingFinalizedClosure ??= { owner, lastFrameOrdinal: frame.ordinal, lastFrameAs };
    else this.rotateFinalizedLapPart(frame, locator, lastFrameAs);
  }

  private rotateFinalizedLapPart(frame: FrameRef, locator: ParserReplayLocator | null, lastFrameAs: "record" | "context"): void {
    if (lastFrameAs === "context") {
      this.rotate(frame.end, locator, null, "context");
      return;
    }
    if (this.recordsTrailingContext) this.current.trailingContextFrameCount = Math.max(this.current.trailingContextFrameCount ?? 0, 1);
    this.current.records--;
    this.current.sourceEnd = frame.start;
    this.rotate(frame.start, locator, null, "record", this.gameId === "raceroom" ? this.current : undefined);
  }

  private resolvePendingFinalizedClosure(): void {
    const pending = this.pendingFinalizedClosure;
    if (!pending) return;
    this.pendingFinalizedClosure = null;
    const owner = this.current.owner;
    const frame = this.lastFrame;
    if (!owner?.finalized || owner.abandoned || owner !== pending.owner || !frame || frame.ordinal !== pending.lastFrameOrdinal) return;
    this.rotateFinalizedLapPart(frame, null, pending.lastFrameAs);
  }

  private finalizePendingClosureForStop(): void {
    if (this.pendingFinalizedClosure?.lastFrameAs === "record") this.resolvePendingFinalizedClosure();
    else this.pendingFinalizedClosure = null;
  }

  private rotate(startOffset: number, locator: ParserReplayLocator | null, ordinal: number | null, lastFrameAs: "record" | "context", retainedPredecessor?: Part): void {
    // LMU parses each complete native frame independently; an empty reset is
    // sufficient when bounded replay history has no locator. RaceRoom auxiliary
    // parts are context-free because their manifest contract forbids parser
    // initialization on non-lap chunks.
    const contextFreeAuxiliary = this.gameId === "raceroom" && ordinal === null;
    const plan = contextFreeAuxiliary ? null : locator ? materializeParserInitializationPlan(locator) : this.gameId === "lmu"
      ? { anchorPayload: new Uint8Array(), precedingRecords: [] }
      : null;
    if (!contextFreeAuxiliary && !plan) throw new Error(`Parser initialization unavailable at source offset ${startOffset}`);
    // Manifest ordinals count all source records, including parser priming; ownership ordinal remains native.
    const logicalSourceOrdinal = this.current.firstOrdinal + this.current.records;
    const rotated = this.writer.rotate();
    if (this.current.owner && !this.current.owner.abandoned) {
      this.current.owner.nextLapOffset = lastFrameAs === "record" ? this.lastFrame?.localOffset ?? null : null;
      this.closedLapPart = this.current;
    }
    const next = this.part(rotated.current, logicalSourceOrdinal, startOffset, ordinal === null ? "auxiliary" : "lap");
    this.parts.set(next.info.id, next); this.current = next; next.encoder!.requestCheckpoint();
    if (retainedPredecessor) {
      retainedPredecessor.trailingContextFrameCount = 1;
      retainedPredecessor.retainedBoundarySuccessor = next;
      retainedPredecessor.lastTimestamp = undefined;
    }
    const header = Buffer.concat([encodeMetaFrame(), encodeSparseCaptureFormatFrame()]);
    next.prefixBytes = header.length; this.append(header);
    if (plan?.anchorPayload.length) {
      const bootstrap = encodeParserBootstrapFrame(this.gameId, plan.anchorPayload);
      next.bootstrapHash = createHash("sha256").update(plan.anchorPayload).digest("hex");
      next.prefixBytes += bootstrap.length; this.append(bootstrap);
      const contextFrame = lastFrameAs === "context" ? this.lastFrame : null;
      if (plan.precedingRecords.length || contextFrame) {
        const contextStart = encodeSegmentContextFrame(); next.prefixBytes += contextStart.length; this.append(contextStart);
        for (const record of plan.precedingRecords) {
          const version = this.gameId === "lmu" && record.frame.length >= 10 ? record.frame.readUInt16LE(8) : 0;
          const partition = this.gameId === "lmu" ? partitionLMUSourceFrame(record.frame, false) : null;
          if (this.gameId === "lmu" && (version === 2 || version === 3) && !partition) throw new Error("LMU parser context cannot be safely partitioned");
          const contextFrame = partition?.primary ?? this.withoutUnstoredChannels(record.frame);
          const bytes = Buffer.concat([encodeFrameLength(contextFrame.length, record.timestampMs), contextFrame]);
          next.prefixBytes += bytes.length; this.append(bytes);
        }
        if (contextFrame) {
          const bytes = Buffer.concat([encodeFrameLength(contextFrame.frame.length, contextFrame.timestamp), contextFrame.frame]);
          next.prefixBytes += bytes.length; this.append(bytes);
        }
        const end = encodeSegmentContextEndFrame(); next.prefixBytes += end.length; this.append(end);
      }
    }
    if (this.lastFrame && lastFrameAs === "record") {
      const context = contextFreeAuxiliary ? undefined : this.lastFrame.captureContextRecords ?? this.lastFrame.captureContext?.();
      if (context?.length) {
        const start = encodeSegmentContextFrame(), end = encodeSegmentContextEndFrame();
        this.append(start); next.prefixBytes += start.length;
        for (const record of context) { this.append(record); next.prefixBytes += record.length; }
        this.append(end); next.prefixBytes += end.length;
      }
      for (const prefix of contextFreeAuxiliary ? [] : this.lastFrame.capturePrefixes ?? []) { this.append(prefix); next.prefixBytes += prefix.length; }
      const boundaryLocalOffset = next.localOffset;
      const encoded = next.encoder!.encode(this.lastFrame.frame, boundaryLocalOffset);
      const boundary = Buffer.concat([encodeFrameLength(encoded.length, this.lastFrame.timestamp), encoded]);
      if (ordinal !== null) next.owner = { startOrdinal: ordinal, count: 1, trailing: 0, finalized: false, abandoned: false, ownedByteOffset: boundaryLocalOffset, lapNumber: null, complete: false, nextLapOffset: null };
      next.records = 1; next.sourceStart = this.lastFrame.start; next.sourceEnd = this.lastFrame.end;
      next.firstTimestamp = this.lastFrame.timestamp; next.lastTimestamp = this.lastFrame.timestamp;
      this.lastFrame = { ...this.lastFrame, localOffset: boundaryLocalOffset };
      this.append(boundary);
    }
  }
  private appendStoredFrame(frame: FrameRef): void {
    for (const prefix of frame.capturePrefixes ?? []) this.append(prefix);
    const localOffset = this.current.localOffset;
    const encoded = this.current.encoder!.encode(frame.frame, localOffset);
    this.append(Buffer.concat([encodeFrameLength(encoded.length, frame.timestamp), encoded]));
    this.current.records += 1 + (frame.prefixRecordCount ?? 0);
    this.current.sourceEnd = frame.end;
    this.current.lastTimestamp = frame.timestamp;
    this.current.owner!.count++;
    this.lastFrame = { ...frame, localOffset };
  }
  private part(info: PreopenedFileInfo, ordinal: number, sourceStart: number, kind: Part["kind"]): Part {
    return { info, encoder: new SparseCaptureEncoder(this.gameId), localOffset: 0, prefixBytes: 0, records: 0, firstOrdinal: ordinal, sourceStart, sourceEnd: sourceStart, kind };
  }
  private append(bytes: Buffer): void { this.writer.appendOwned(bytes); this.current.localOffset += bytes.length; }
  private ordinalAt(offset: number): number | null { return this.lastFrame?.start === offset ? this.lastFrame.ordinal : null; }

  private async closed(info: PreopenedFileInfo): Promise<void> {
    const part = this.parts.get(info.id);
    if (!part || this.failure) return;
    if (this.gameId === "raceroom" && part.records === 0 && info.byteLength === part.prefixBytes) {
      part.encoder = null;
      this.parts.delete(info.id);
      await rm(info.path, { force: true }).catch(() => {});
      return;
    }
    part.closed = true;
    part.encoder = null;
    this.schedulePublication();
  }
  private trailingContext(part: Part, owner: Owner | undefined): { trailingContextFrameCount?: number } {
    if (this.recordsTrailingContext) return { trailingContextFrameCount: Math.max(part.trailingContextFrameCount ?? 0, owner?.trailing ?? 0) };
    if (owner?.binding) return { trailingContextFrameCount: owner.trailing };
    return part.retainedBoundarySuccessor ? { trailingContextFrameCount: 1 } : {};
  }

  private lapAttributionFields(lap: LapAttributionRow | undefined): Partial<Chunk> {
    return {
      ...(lap?.sourceClockDomain == null ? {} : { sourceClockDomain: lap.sourceClockDomain }),
      ...(lap?.sourceLapStartMs == null ? {} : { sourceLapStartMs: lap.sourceLapStartMs }),
      ...(lap?.sourceLapEndMs == null ? {} : { sourceLapEndMs: lap.sourceLapEndMs }),
      ...(lap?.driverAttribution ? { driverAttribution: lap.driverAttribution } : {}),
      ...(lap?.driverAttributionStints ? { driverAttributionStints: lap.driverAttributionStints } : {}),
    };
  }

  private async lapSourceIdentity(part: Part, owner: Owner, lapId: number, session: OriginalSessionIdentity | null | undefined): Promise<Partial<Chunk>> {
    // Offline preparation has no database; its laps carry no original identity.
    const lap = this.sessionId === null || this.preparedLap ? undefined : await db.select({
      lapGuid: laps.lapGuid, driverAttribution: laps.driverAttribution,
      driverAttributionStints: laps.driverAttributionStints,
      sourceClockDomain: laps.sourceClockDomain, sourceLapStartMs: laps.sourceLapStartMs,
      sourceLapEndMs: laps.sourceLapEndMs,
    }).from(laps).where(and(eq(laps.id, lapId), eq(laps.sessionId, this.sessionId))).get();
    if (!this.preparedLap && (!lap || (session?.nativeCaptureOrigin && !lap.lapGuid))) throw new Error(`Lap ${lapId} has no persistent original GUID`);
    // Native closure binds this recorder revision after the final manifest is published.
    const originalSourceRevision = session?.originalSourceRevision ?? (session?.nativeCaptureOrigin ? this.manifestRevision : null);
    return {
      ...(lap?.lapGuid ? { lapGuid: lap.lapGuid } : {}),
      ...(session?.originalActivityId ? { originalActivityId: session.originalActivityId } : {}),
      ...(originalSourceRevision == null ? {} : { originalSourceRevision }),
      ...this.lapAttributionFields(lap),
      sourceCoverageStart: part.firstOrdinal, sourceCoverageEnd: part.firstOrdinal + owner.count,
      sourceCoverageComplete: true, sourceRevision: this.manifestRevision,
    };
  }

  private async manifestChunk(part: Part, session: OriginalSessionIdentity | null | undefined): Promise<Chunk> {
    const owner = part.owner && !part.owner.abandoned ? part.owner : undefined;
    const binding = owner?.binding;
    const id = part.chunkId ?? randomUUID();
    part.chunkId = id;
    const identity = binding && owner ? await this.lapSourceIdentity(part, owner, binding.lapId, session) : {};
    return Schema.decodeSync(ChunkSchema)({
      id, kind: binding ? "lap" : "auxiliary",
      ...(binding ? { lapId: String(binding.lapId), lapNumber: binding.lapNumber } : {}),
      ...identity,
      path: basename(part.info.path), byteLength: part.info.byteLength, firstOrdinal: part.firstOrdinal,
      recordCount: part.records, sourceStart: part.firstOrdinal, sourceEnd: part.firstOrdinal + part.records,
      sourceByteStart: part.sourceStart, sourceByteEnd: part.sourceEnd, sourceRecordByteOffset: part.prefixBytes,
      ...(part.firstTimestamp === undefined ? {} : { firstTimestamp: part.firstTimestamp }),
      ...(part.lastTimestamp === undefined ? {} : { lastTimestamp: part.lastTimestamp }),
      ...(binding && owner ? { ownedFrameByteOffset: owner.ownedByteOffset, ownedFrameCount: owner.count } : {}),
      ...this.trailingContext(part, owner),
      ...(part.bootstrapHash ? { parserBootstrapHash: part.bootstrapHash } : {}),
    });
  }

  private async publishableChunks(session: OriginalSessionIdentity | null | undefined): Promise<{ chunks: Chunk[]; sourceEnd: number; recordEnd: number }> {
    const chunks: Chunk[] = [];
    let sourceEnd = META_FRAME_BYTES;
    let recordEnd = 0;
    for (const part of this.parts.values()) {
      if (this.gameId === "raceroom" && part.records === 0) continue;
      if (!isPublishable(part) || (part.retainedBoundarySuccessor && !isPublishable(part.retainedBoundarySuccessor))) break;
      chunks.push(await this.manifestChunk(part, session));
      sourceEnd = part.sourceEnd;
      recordEnd = part.firstOrdinal + part.records;
    }
    return { chunks, sourceEnd, recordEnd };
  }

  private async buildManifestSnapshot(sourceClosed = false): Promise<Manifest> {
    const session = this.sessionId === null || this.preparedLap ? null : await db.select({
      originalActivityId: sessions.originalActivityId, ownerUserId: sessions.ownerUserId,
      originalSourceRevision: sessions.originalSourceRevision,
      nativeCaptureOrigin: sessions.nativeCaptureOrigin,
    }).from(sessions).where(eq(sessions.id, this.sessionId)).get();
    const { chunks, sourceEnd, recordEnd } = await this.publishableChunks(session);
    this.manifest = Schema.decodeSync(ManifestSchema)({
      version: 3, gameId: this.gameId, sourceRevision: this.manifestRevision,
      ...(session?.originalActivityId ? { originalActivityId: session.originalActivityId, ownerUserId: session.ownerUserId } : {}),
      sourceClosed,
      sourceByteLength: sourceEnd, sourceRecordCount: recordEnd,
      sourceCoordinates: "native-wire-v1",
      ...(this.gameId === "lmu" ? { opponentRetention: this.opponentRetentionOverride ?? (this.recordLmuOpponents ? "retained" : "not-recorded") } : {}),
      ...(this.companionDescriptor ? { opponentCompanion: this.companionDescriptor } : {}),
      chunks,
    });
    return this.manifest;
  }
  private schedulePublication(): void {
    if (this.failure || this.sealed) return;
    this.publicationRequested = true;
    if (this.publicationTask) return;
    this.publicationTask = Promise.resolve().then(async () => {
      await this.ready;
      await this.startupTask;
      while (this.publicationRequested && !this.failure) {
        this.publicationRequested = false;
        const snapshot = await this.buildManifestSnapshot();
        await persistCaptureManifest(this.manifestPath, snapshot);
        this.persistedManifest = snapshot;
        await this.publishReady(snapshot);
      }
    }).catch((error) => this.fail(error)).finally(() => {
      this.publicationTask = null;
      if (this.publicationRequested && !this.failure) this.schedulePublication();
    });
  }
  private async publishReady(snapshot: Manifest): Promise<void> {
    if (this.sessionId === null || this.persistedManifest !== snapshot) return;
    await this.sourceRegistered;
    for (const chunk of snapshot.chunks) {
      if (chunk.kind !== "lap" || chunk.lapId === undefined || chunk.ownedFrameCount === undefined) continue;
      if (this.publishedLapIds.has(Number(chunk.lapId))) continue;
      const part = [...this.parts.values()].find((candidate) => basename(candidate.info.path) === chunk.path);
      const binding = part?.owner?.binding;
      if (!binding) continue;
      if (String(binding.lapId) !== chunk.lapId || chunk.ownedFrameCount !== binding.frameCount ||
          chunk.lapNumber !== binding.lapNumber) throw new Error(`Persisted lap ${binding.lapId} disagrees with direct capture ownership`);
      if (this.preparedLap) {
        this.preparedLap(binding, part!.owner!.startOrdinal);
        this.publishedLapIds.add(binding.lapId);
        continue;
      }
      await withDatabaseWrite(() => db.transaction(async (tx) => {
        const updated = await tx.update(laps).set({
          captureChunkId: chunk.id, sourceFrameStart: part!.owner!.startOrdinal, sourceFrameCount: chunk.ownedFrameCount,
        }).where(and(
          eq(laps.id, binding.lapId), eq(laps.sessionId, this.sessionId!),
          eq(laps.rawByteOffset, binding.startByteOffset), eq(laps.rawFrameCount, binding.frameCount),
        )).run();
        if (updated.rowsAffected !== 1) throw new Error(`Lap ${binding.lapId} changed during direct capture publication`);
        const sessionUpdated = await tx.update(sessions).set({
          rawFile: this.manifestPath, captureManifestFile: this.manifestPath,
          captureLayoutVersion: 1, captureArchiveFile: null,
        }).where(eq(sessions.id, this.sessionId!)).run();
        if (sessionUpdated.rowsAffected !== 1) throw new Error(`Session ${this.sessionId} changed during direct capture publication`);
      }));
      this.publishedLapIds.add(binding.lapId);
      this.notify({ type: "lap-capture-ready", sessionId: this.sessionId, lapId: binding.lapId });
    }
  }

}

export class DirectSessionRecorderAdapter extends SparseSessionRecorderAdapter {
  private directCapture: DirectCaptureRecording | null = null;
  private readonly directOwnership: SessionOwnership;
  private readonly directOptions: DirectCaptureRecordingOptions;
  private directEpoch = 0;
  constructor(ownership: SessionOwnership = "mine", options: DirectCaptureRecordingOptions = {}) {
    super(ownership, {}, "offline");
    this.directOwnership = ownership; this.directOptions = options;
  }
  override get active(): boolean { return this.directCapture?.active ?? false; }
  override get path(): string | null { return this.directCapture?.path ?? null; }
  override get epoch(): number { return this.directEpoch; }
  override get sourceOrdinal(): number | undefined { return this.directCapture?.sourceOrdinal; }
  override get workerRecorder(): null { return null; }
  // fallow-ignore-next-line unused-class-member -- part of release-gated live capture; docs/contributing/telemetry-recordings.md keeps it out of production boot
  override get supportsLiveSplitting(): false { return false; }
  get capture(): DirectCaptureRecording | null { return this.directCapture; }
  override lapSnapshots(): LiveLapSnapshots { return this.directCapture?.lapSnapshots() ?? NO_LAP_SNAPSHOTS; }
  get ready(): Promise<void> { return this.directCapture?.ready ?? Promise.resolve(); }
  override start(gameId: GameId): void {
    const directory = resolve(resolveRecordingGameDirectory(gameId, this.directOwnership), `${timestampForFilename()}-${randomUUID()}`);
    this.directCapture = new DirectCaptureRecording(gameId, directory, join(directory, "capture-manifest.json"), {
      ...this.directOptions,
      recordLmuOpponents: this.directOptions.recordLmuOpponents ?? loadSettings().recordLmuOpponents,
    });
    this.directEpoch++;
  }
  detachCapture(): DirectCaptureRecording | null { const capture = this.directCapture; this.directCapture = null; if (capture) capture.retiring = true; return capture; }
  override writeMetaFrame(): void { this.directCapture?.writeMetaFrame(); }
  override writeRecord(buf: Buffer, frameTimeMs?: number): void { this.directCapture?.writeRecord(buf, frameTimeMs); }
  writePrefixedRecord(frame: Buffer, timestamp: number | undefined, prefixes: readonly Buffer[], context?: () => readonly Buffer[]): number {
    if (!this.directCapture) throw new Error("No active direct capture");
    return this.directCapture.writePrefixedRecord(frame, timestamp, prefixes, context);
  }
  override writeRawCaptureBytes(buf: Buffer): void { this.directCapture?.writeRawCaptureBytes(buf); }
  override writeSegmentBoundary(): void { this.directCapture?.writeSegmentBoundary(); }
  override requestFullCheckpoint(): void { this.directCapture?.requestFullCheckpoint(); }
  override getCurrentByteOffset(): number { return this.directCapture?.getCurrentByteOffset() ?? 0; }
  async drainWrites(): Promise<void> { await this.directCapture?.drainWrites(); }
  override flush(): void { this.directCapture?.flush(); }
  override stop(sourceClosed = false): Promise<void> { const capture = this.directCapture; this.directCapture = null; return capture?.stop(sourceClosed) ?? Promise.resolve(); }
}
