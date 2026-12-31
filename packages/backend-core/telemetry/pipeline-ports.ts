import { tryBeginOnlineRecordingSourceMutation } from "@raceiq/db/online-recording-source-queries";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { Effect, Schedule } from "effect";
import type { Worker } from "node:worker_threads";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionOwnership } from "@raceiq/shared/racing/sessions/types";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import {
  currentTelemetryVersionIdentity,
  type DbAdapter,
  type InsertLapParams,
  type PersistedLapBinding,
  type SessionIdentity,
  type TimeAttackRunRecord,
  type SessionRecorderAdapter,
} from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { insertSession, updateSessionRawFile, updateSessionCarTrack, correctProvisionalAcEvoSessionType, markSessionCaptureFormatCurrent, fillSessionSourceEventId, saveSessionSuspensionIdle, type SessionSourceOrigin } from "../db/session-queries";
import { deleteLapOnly, insertLap, updateCapturedLap, setLapMetrics, updateLapCarSetup as updateLapCarSetupQuery } from "../db/lap-mutation-queries";
import { getLaps } from "../db/lap-read-queries";
import { getLapsForExclusionScope, setLapAutoExclusion, getLapExperimentScope } from "../db/experiment-lap-queries";
import { notifyDriverProfileLap } from "../driver-profile/lap-notifier";
import type { ExclusionScopeLap } from "@raceiq/game-sdk/experiments/auto-exclude";
import { getTuneAssignment } from "@raceiq/db/tune-queries";
import { insertTimeAttackRun } from "@raceiq/db/time-attack-queries";
import { WorkerSessionRecorder, type WorkerRecorderOptions } from "@raceiq/capture-formats/session/worker-recorder";
import { SparseSessionRecorder } from "@raceiq/capture-formats/session/sparse-recorder";
import { resolveRecordingGameDirectory } from "@raceiq/runtime-config/recording-directory";
import { timestampForFilename } from "@raceiq/game-sdk/session-capture/filename";
import { registerAcEvoCar, registerAcEvoTrack } from "../db/ac-evo-discovery";
import { notifyOnlineSync } from "@raceiq/online/server/sync-events";
import type { DriverAttributionStint, GameIdentityBinding, NativeDriverActor } from "@raceiq/shared/driver-attribution";
import { getLocalGameBindingSnapshot, upsertLocalGameBinding } from "@raceiq/db/local-account-queries";
import { replaceSessionDriverAttributionStints } from "@raceiq/db/driver-summary-ledger-queries";
import { closeNativeOriginalActivitySource, finalizeNativeOriginalActivitySource } from "@raceiq/db/original-activity-queries";
import { encodeNativeDriverBinding } from "@raceiq/game-sdk/lap-detection/native-attribution";

const AC_EVO_LOCAL_ROLE_IDENTITY = JSON.stringify({ schemaVersion: 1, actorId: "ac-evo-control:local-player", bindingScope: "installation" });
/** F1 names its own local player in each packet: offline without a network ID, online with one. */
const F1_LOCAL_DRIVER_SOURCES: ReadonlySet<string> = new Set(["f1-2025-udp-local-controller", "f1-2025-udp-participant"]);
const LMU_LOCAL_ROLE_IDENTITY = JSON.stringify({ schemaVersion: 1, actorId: "lmu-control:0", bindingScope: "installation" });

const AC_EVO_ROLES: ReadonlySet<string> = new Set(["ac-evo-control:local-player", "ac-evo-control:other"]);
const LMU_ROLES: ReadonlySet<string> = new Set(["lmu-control:0", "lmu-control:1", "lmu-control:2"]);

/** AC EVO and LMU name a fixed local control role, so one binding serves every session. */
function isInstallationRole(actor: NativeDriverActor): boolean {
  if (actor.bindingScope !== "installation") return false;
  if (actor.gameId === "ac-evo") return actor.source === "ac-evo-shared-memory" && AC_EVO_ROLES.has(actor.actorId);
  return actor.gameId === "lmu" && actor.source === "lmu-shared-memory-player-scoring" && LMU_ROLES.has(actor.actorId);
}

function keepsExistingBinding(existing: GameIdentityBinding, actor: NativeDriverActor): boolean {
  // An F1 identity names one session, so a choice the driver made in an earlier one says nothing about this one.
  if (existing.confirmation === "user_confirmed" && actor.gameId !== "f1-2025") return true;
  if (existing.sourceKind !== actor.source &&
      !(F1_LOCAL_DRIVER_SOURCES.has(actor.source) && F1_LOCAL_DRIVER_SOURCES.has(existing.sourceKind))) return true;
  // Another player ID later in the same F1 session, also after a restart, is not proven to be the same driver.
  return actor.gameId === "f1-2025" && existing.nativeIdentity !== encodeNativeDriverBinding(actor) &&
    existing.nativeIdentity.endsWith(`"sessionId":"${actor.sessionId}"}`);
}

function isStaleState(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "stale_state";
}

/** What the recorder knows about one lap file at one instant. Plain data, so it can cross a thread boundary. */
export interface LiveLapSnapshot {
  readonly path: string;
  readonly gameId: GameId;
  readonly sessionId: number;
  readonly lapNumber: number;
  /** File position of the lap's first own frame. */
  readonly ownedByteOffset: number;
  /** Bytes the writer has confirmed; queued bytes are not included. */
  readonly writtenBytes: number;
  /** File position of the first frame that belongs, or may belong, to the next lap. */
  readonly candidateStartLocalOffset: number | null;
  /** Frames the lap owns; null until the detector has ended it. */
  readonly ownedFrameCount: number | null;
  /** True once the detector has confirmed a finished lap. */
  readonly complete: boolean;
}

export interface LiveLapSnapshots {
  readonly active: LiveLapSnapshot | null;
  /** The last lap that ended, until its published recording can be read instead. */
  readonly closed: LiveLapSnapshot | null;
}

export const NO_LAP_SNAPSHOTS: LiveLapSnapshots = { active: null, closed: null };

function isConstraintViolation(error: unknown): boolean {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (/SQLITE_CONSTRAINT|constraint failed/i.test(cause.message)) return true;
  }
  return false;
}

// A lap is one autocommitted insert: when it fails nothing was stored, so a retry cannot duplicate it.
function insertLapWithRetry(args: InsertLapParams): Promise<number> {
  return Effect.runPromise(Effect.tryPromise({ try: () => insertLap(...args), catch: (error) => error }).pipe(
    Effect.retry({ times: 3, schedule: Schedule.exponential("250 millis"), while: (error) => !isConstraintViolation(error) }),
  ));
}

/** Delegates to the real query functions. Used in production. */
export class RealDbAdapter implements DbAdapter {
  tryBeginSourceMutation(sessionId: number): Promise<boolean> {
    return tryBeginOnlineRecordingSourceMutation(sessionId);
  }

  async resolveAcEvoIdentity(carName: string, trackName: string, configuration: string): Promise<SessionIdentity | undefined> {
    const [carId, trackId] = await Promise.all([registerAcEvoCar(carName), registerAcEvoTrack(trackName, configuration)]);
    return carId && trackId ? { carId, trackId } : undefined;
  }

  private readonly lapBindingListeners = new Set<(binding: PersistedLapBinding) => void>();
  private readonly pendingLapWrites = new Map<number, Set<Promise<number>>>();
  private readonly lapWriteTails = new Map<number, Promise<unknown>>();
  private readonly lapWriteFailures = new Map<number, Error>();
  private readonly lapWriteFailureListeners = new Set<(sessionId: number, lapNumber: number, error: Error) => void>();
  private readonly lapInvalidationListeners = new Set<(lapId: number) => void>();

  async drainLapWrites(sessionId: number): Promise<void> {
    const writes = this.pendingLapWrites.get(sessionId);
    let rejectedWrite: Error | null = null;
    if (writes) {
      const results = await Promise.allSettled(writes);
      for (const result of results) {
        if (result.status === "rejected" && !rejectedWrite) {
          rejectedWrite = result.reason instanceof Error ? result.reason : new Error(String(result.reason));
        }
      }
    }
    // A failed source write is not repaired by a second drain. Never certify its partial membership.
    const failure = this.lapWriteFailures.get(sessionId) ?? rejectedWrite;
    if (failure) throw failure;
  }

  subscribeLapBindings(listener: (binding: PersistedLapBinding) => void): () => void {
    this.lapBindingListeners.add(listener);
    return () => this.lapBindingListeners.delete(listener);
  }

  subscribeLapWriteFailures(listener: (sessionId: number, lapNumber: number, error: Error) => void): () => void {
    this.lapWriteFailureListeners.add(listener);
    return () => this.lapWriteFailureListeners.delete(listener);
  }

  subscribeLapInvalidations(listener: (lapId: number) => void): () => void {
    this.lapInvalidationListeners.add(listener);
    return () => this.lapInvalidationListeners.delete(listener);
  }
  private readonly sessionScopes = new Map<number, {
    gameId: GameId;
    carId: string;
    trackId: string;
    versionIdentity: TelemetryVersionIdentity;
    lapIds: Set<number>;
    sourceRevision: string | null;
  }>();
  private readonly options: { notifyDriverProfile?: boolean; ownership?: SessionOwnership; sourceOrigin?: SessionSourceOrigin };
  private bindingSnapshot: Promise<{ revision: number; bindings: GameIdentityBinding[] }> | null = null;
  private bindingSnapshotAt = -Infinity;
  private f1NativeIdentity: { sessionId: string; actorId: string; value: string } | null = null;

  constructor(options: { notifyDriverProfile?: boolean; ownership?: SessionOwnership; sourceOrigin?: SessionSourceOrigin } = {}) {
    this.options = options;
  }

  invalidateDriverBindingSnapshot(): void {
    this.bindingSnapshot = null;
    this.bindingSnapshotAt = -Infinity;
  }

  private isLocalRole(actor: NativeDriverActor): boolean {
    if (actor.gameId !== "f1-2025") return isInstallationRole(actor);
    return F1_LOCAL_DRIVER_SOURCES.has(actor.source) && actor.bindingScope === "session" &&
      (this.f1NativeIdentity?.sessionId !== actor.sessionId || this.f1NativeIdentity.actorId === actor.actorId);
  }

  /**
   * Binds the SDK's defined local control role, not the currently observed actor.
   * A current AI/remote observation stays Other; no synthetic Self observation is made.
   */
  private localRoleIdentity(actor: NativeDriverActor): string {
    if (actor.gameId === "ac-evo") return AC_EVO_LOCAL_ROLE_IDENTITY;
    if (actor.gameId === "lmu") return LMU_LOCAL_ROLE_IDENTITY;
    if (this.f1NativeIdentity?.sessionId !== actor.sessionId) {
      this.f1NativeIdentity = { sessionId: actor.sessionId, actorId: actor.actorId, value: encodeNativeDriverBinding(actor) };
    }
    return this.f1NativeIdentity.value;
  }

  async getDriverBindings(actor?: NativeDriverActor | null): Promise<{ revision: number; bindings: GameIdentityBinding[] }> {
    // This wall clock only throttles DB reads; it is never attribution/source evidence.
    const now = performance.now();
    if (!this.bindingSnapshot || now - this.bindingSnapshotAt >= 250) {
      this.bindingSnapshotAt = now;
      this.bindingSnapshot = getLocalGameBindingSnapshot().catch((error) => {
        this.bindingSnapshot = null;
        throw error;
      });
    }
    const snapshotPromise = this.bindingSnapshot;
    const snapshot = await snapshotPromise;
    if (!actor || !this.isLocalRole(actor) || this.options.sourceOrigin?.kind !== "native_capture") return snapshot;
    const existing = snapshot.bindings.find((binding) => binding.gameId === actor.gameId);
    if (existing && keepsExistingBinding(existing, actor)) return snapshot;
    // A current AI/remote observation stays Other; no synthetic Self observation is made.
    const nativeIdentity = this.localRoleIdentity(actor);
    if (existing?.nativeIdentity === nativeIdentity) return snapshot;
    try {
      await upsertLocalGameBinding({ id: existing?.id ?? randomUUID(), gameId: actor.gameId,
        sourceKind: actor.source, nativeIdentity, confirmation: "native_verified", revision: (existing?.revision ?? 0) + 1 },
      { expectedSnapshotRevision: snapshot.revision, isCurrent: () => this.bindingSnapshot === snapshotPromise });
    } catch (error) {
      if (!isStaleState(error)) throw error;
      // A concurrent explicit confirmation wins; observe its actual row without retrying a write.
      this.invalidateDriverBindingSnapshot();
      return this.getDriverBindings();
    }
    this.bindingSnapshot = getLocalGameBindingSnapshot();
    return this.bindingSnapshot;
  }
  setSessionDriverAttribution(sessionId: number, stints: readonly DriverAttributionStint[]): Promise<void> {
    return replaceSessionDriverAttributionStints(sessionId, stints);
  }
  setOriginalActivitySourceRevision(sessionId: number, sourceRevision: string): void {
    const scope = this.sessionScopes.get(sessionId);
    if (scope && sourceRevision.trim()) scope.sourceRevision = sourceRevision;
  }
  /** Release only after genuine source close; this never publishes coverage. */
  releaseSessionSourceTracking(sessionId: number): void {
    this.sessionScopes.delete(sessionId);
    this.lapWriteFailures.delete(sessionId);
  }
  async finalizeOriginalActivitySource(sessionId: number): Promise<void> {
    if (this.options.sourceOrigin?.kind !== "native_capture") return;
    await this.drainLapWrites(sessionId);
    const scope = this.sessionScopes.get(sessionId);
    if (!scope?.sourceRevision) return;
    // The actual manifest/observed-source revision is independent of the DB's
    // source-content equivalence hash and immutable original activity identity.
    await closeNativeOriginalActivitySource(sessionId, {
      sourceRevision: scope.sourceRevision, lapCount: scope.lapIds.size, gapCount: 0,
    });
    await finalizeNativeOriginalActivitySource(sessionId);
    this.releaseSessionSourceTracking(sessionId);
  }
  async insertSession(carId: string, trackId: string, gameId: GameId, sessionType?: string, versionIdentity?: TelemetryVersionIdentity, ownership?: SessionOwnership, sourceEventId?: string | null): Promise<number> {
    const identity = versionIdentity ?? currentTelemetryVersionIdentity(gameId);
    const sessionId = await insertSession(carId, trackId, gameId, sessionType, identity, ownership ?? this.options.ownership, this.options.sourceOrigin ?? { kind: "unknown" }, sourceEventId);
    this.sessionScopes.set(sessionId, { gameId, carId, trackId, versionIdentity: identity, lapIds: new Set(), sourceRevision: null });
    return sessionId;
  }

  insertLap(...args: InsertLapParams): Promise<number> {
    return this.writeLap(null, args);
  }
  completeProvisionalLap(lapId: number, ...args: InsertLapParams): Promise<number> {
    return this.writeLap(lapId, args);
  }
  private writeLap(retainedLapId: number | null, args: InsertLapParams): Promise<number> {
    const [sessionId, lapNumber, , , rawByteOffset, rawFrameCount] = args;
    // Remove the short provisional capture binding before the engine seals its extended window.
    if (retainedLapId !== null) for (const listener of this.lapInvalidationListeners) listener(retainedLapId);
    let writes = this.pendingLapWrites.get(sessionId);
    if (!writes) {
      writes = new Set();
      this.pendingLapWrites.set(sessionId, writes);
    }
    const previous = this.lapWriteTails.get(sessionId);
    const pending = (async () => {
      await previous?.catch(() => {});
      const scope = this.sessionScopes.get(sessionId);
      const queryArgs: InsertLapParams = [...args];
      queryArgs[11] = args[11] ?? scope?.versionIdentity;
      const lapId = retainedLapId === null
        ? await insertLapWithRetry(queryArgs)
        : await updateCapturedLap(retainedLapId, ...queryArgs);
      scope?.lapIds.add(lapId);
      if (scope && this.options.notifyDriverProfile !== false) notifyDriverProfileLap(scope.gameId);
      if (rawByteOffset !== null) {
        const binding = { sessionId, lapId, lapNumber, startByteOffset: rawByteOffset, frameCount: rawFrameCount };
        for (const listener of this.lapBindingListeners) listener(binding);
      }
      notifyOnlineSync();
      return lapId;
    })();
    writes.add(pending);
    this.lapWriteTails.set(sessionId, pending);
    void pending.finally(() => {
      writes.delete(pending);
      if (this.lapWriteTails.get(sessionId) === pending) this.lapWriteTails.delete(sessionId);
      if (writes.size === 0) this.pendingLapWrites.delete(sessionId);
    }).catch(() => {});
    void pending.catch((failure) => {
      const error = failure instanceof Error ? failure : new Error(String(failure));
      this.lapWriteFailures.set(sessionId, error);
      for (const listener of this.lapWriteFailureListeners) listener(sessionId, lapNumber, error);
    });
    return pending;
  }
  async deleteLap(lapId: number): Promise<void> {
    await deleteLapOnly(lapId);
    for (const scope of this.sessionScopes.values()) scope.lapIds.delete(lapId);
    for (const listener of this.lapInvalidationListeners) listener(lapId);
  }
  setLapMetrics(lapId: number, fuelPerLap: number | null, tyreWear: number | null, tyreCompound: string): Promise<void> {
    return setLapMetrics(lapId, fuelPerLap, tyreWear, tyreCompound);
  }
  updateLapCarSetup(lapId: number, carSetup: object | null): Promise<void> {
    return updateLapCarSetupQuery(lapId, carSetup);
  }
  getLaps(gameId: GameId, limit: number): Promise<LapMeta[]> {
    return getLaps(gameId, limit);
  }
  async updateSessionRawFile(sessionId: number, rawFile: string, lapDetectorVersion: string, sparseCapture = false): Promise<void> {
    await updateSessionRawFile(sessionId, rawFile, lapDetectorVersion);
    if (sparseCapture) await markSessionCaptureFormatCurrent(sessionId);
    notifyOnlineSync();
  }
  async fillSessionSourceEventId(sessionId: number, sourceEventId: string): Promise<void> {
    await fillSessionSourceEventId(sessionId, sourceEventId);
  }
  async saveSuspensionIdle(sessionId: number, idle: SuspensionIdle): Promise<void> {
    await saveSessionSuspensionIdle(sessionId, idle);
  }

  async correctProvisionalAcEvoSessionType(sessionId: number, provisionalType: string | null, sessionType: string): Promise<void> {
    await correctProvisionalAcEvoSessionType(sessionId, provisionalType, sessionType);
  }

  async insertTimeAttackRun(run: TimeAttackRunRecord): Promise<void> {
    await insertTimeAttackRun(run);
  }

  async updateSessionCarTrack(sessionId: number, carId: string, trackId: string): Promise<void> {
    await updateSessionCarTrack(sessionId, carId, trackId);
    const existing = this.sessionScopes.get(sessionId);
    if (existing) this.sessionScopes.set(sessionId, { ...existing, carId, trackId });
  }
  getLapsForExclusionScope(experimentId: number, tuneId: number): Promise<ExclusionScopeLap[]> {
    return getLapsForExclusionScope(experimentId, tuneId);
  }
  setLapAutoExclusion(lapId: number, excluded: boolean): Promise<void> {
    return setLapAutoExclusion(lapId, excluded);
  }
  getTuneAssignment(gameId: GameId, carId: string, trackId: string): Promise<{ carId: string; trackId: string; tuneId: number; tuneName: string } | null> {
    return getTuneAssignment(gameId, carId, trackId);
  }
  getLapExperimentScope(lapId: number): Promise<{ experimentId: number | null; tuneId: number | null }> {
    return getLapExperimentScope(lapId);
  }
}

let liveCaptureWorkerFactory: ((gameId: GameId) => Worker) | null = null;

/** Backend binds concrete worker codecs without importing game registries here. */
export function configureLiveCaptureWorkerFactory(factory: (gameId: GameId) => Worker): void {
  liveCaptureWorkerFactory = factory;
}

/** Production recorder; all supported games use sparse checkpoints where beneficial. */
export class SparseSessionRecorderAdapter implements SessionRecorderAdapter {
  private readonly ownership: SessionOwnership;
  private readonly workerOptions: WorkerRecorderOptions;
  private readonly mode: "live" | "offline";

  constructor(ownership: SessionOwnership = "mine", workerOptions: WorkerRecorderOptions = {}, mode: "live" | "offline" = "live") {
    this.ownership = ownership;
    this.workerOptions = workerOptions;
    this.mode = mode;
  }

  private inner: WorkerSessionRecorder | SparseSessionRecorder | null = null;
  private currentEpoch = 0;
  get active(): boolean { return this.inner?.recording ?? false; }
  get path(): string | null { return this.inner?.path ?? null; }
  get epoch(): number { return this.currentEpoch; }
  get workerRecorder(): WorkerSessionRecorder | null { return this.inner instanceof WorkerSessionRecorder ? this.inner : null; }
  /** Zero-based ordinal of the most recently accepted native source record. */
  get sourceOrdinal(): number | undefined {
    const count = this.inner?.recordCount;
    return count === undefined || count === 0 ? undefined : count - 1;
  }
  /** The lap being recorded and the last one that ended; only per-lap recordings have them. */
  lapSnapshots(): LiveLapSnapshots { return NO_LAP_SNAPSHOTS; }
  // fallow-ignore-next-line unused-class-member -- part of release-gated live capture; docs/contributing/telemetry-recordings.md keeps it out of production boot
  get supportsLiveSplitting(): boolean { return this.mode === "live" && liveCaptureWorkerFactory !== null; }

  start(gameId: GameId): void {
    const sessionDir = resolveRecordingGameDirectory(gameId, this.ownership);
    if (this.mode === "offline") this.inner = new SparseSessionRecorder(gameId);
    else {
      const worker = this.workerOptions.worker ?? liveCaptureWorkerFactory?.(gameId);
      const maxInFlightBytes = this.workerOptions.maxInFlightBytes ?? 16 * 1024 * 1024;
      this.inner = new WorkerSessionRecorder(gameId, { ...this.workerOptions, maxInFlightBytes,
        maxBatchBytes: this.workerOptions.maxBatchBytes ?? Math.min(4 * 1024 * 1024, maxInFlightBytes),
        worker, canonicalRawCaptureBytes: true });
    }
    this.inner.start(resolve(sessionDir, `${timestampForFilename()}-${randomUUID()}.bin`));
    this.currentEpoch++;
  }

  writeMetaFrame(): void { this.inner?.writeMetaFrame(); }
  requestFullCheckpoint(): void { this.inner?.requestFullCheckpoint(); }
  writeSegmentBoundary(): void { this.inner?.writeSegmentBoundary(); }
  writeRecord(frame: Buffer, frameTimeMs?: number): void { this.inner?.writeRecord(frame, frameTimeMs); }
  writeRawCaptureBytes(bytes: Buffer): void { this.inner?.writeRawCaptureBytes(bytes); }
  getCurrentByteOffset(): number { return this.inner?.getCurrentByteOffset() ?? 0; }
  flush(): void { this.inner?.flush(); }
  // fallow-ignore-next-line unused-class-member -- part of release-gated live capture; docs/contributing/telemetry-recordings.md keeps it out of production boot
  detachRecorder(): WorkerSessionRecorder | null {
    const recorder = this.inner;
    if (recorder && !(recorder instanceof WorkerSessionRecorder)) throw new Error("Cannot detach an offline recorder as a live worker");
    this.inner = null;
    return recorder;
  }
  async stop(): Promise<void> {
    const recorder = this.inner;
    this.inner = null;
    if (recorder) {
      try {
        await recorder.stop();
        notifyOnlineSync();
      } finally {
        if (recorder instanceof WorkerSessionRecorder && (liveCaptureWorkerFactory || this.workerOptions.worker)) await recorder.worker.terminate();
      }
    }
  }
}
