import { stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { and, eq, inArray, lte } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ClassificationMigrationStatus } from "@raceiq/shared/racing/laps/classification-migration";
import { client, readDb } from "@raceiq/db";
import { withDatabaseTransaction } from "@raceiq/db/write-coordination";
import { classificationMigrationMeta, classificationMigrationRecordings, laps, sessions } from "@raceiq/db/schema";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { detectCaptureLaps } from "./capture-lap-detection";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { isSessionActive } from "../telemetry/live-pipeline";
import { wsManager } from "../runtime/websocket-manager";
import {
  classificationMigrationBarrier,
  CLASSIFICATION_MIGRATION_VERSION,
  getClassificationMigrationStatus,
  reconcileClassificationMigrationInventory,
  invalidateStaleCompletedClassificationSources,
  classificationSourceSignature,
  setClassificationMigrationWake,
} from "./classification-migration";
const LEGACY_CATEGORY_BY_REASON: Record<string, string> = {
  inlap: "in_lap",
  outlap: "out_lap",
  "pit lap": "pit_lap",
};

/** Incomplete laps are known outcomes even though no classification applies. */
export function hasKnownClassificationOutcome(lap: {
  classification: string | null;
  invalidReason: string | null;
}): boolean {
  return Boolean(lap.classification) || lap.invalidReason === "incomplete";
}

/** Process one capture then yield before claiming another. */
export async function processNextClassificationRecording(): Promise<boolean> {
  if (isSessionActive()) return false;
  const candidate = await readDb.select().from(classificationMigrationRecordings)
    .where(and(
      eq(classificationMigrationRecordings.version, CLASSIFICATION_MIGRATION_VERSION),
      eq(classificationMigrationRecordings.state, "pending"),
    )).orderBy(classificationMigrationRecordings.recordingId).limit(1).get();
  if (!candidate) return false;
  const claimed = await withDatabaseTransaction(client, async (tx) => {
    const result = await tx.execute({
      sql: "UPDATE classification_migration_recordings SET state='running',attempt=attempt+1,reason=NULL WHERE recording_id=? AND state='pending'",
      args: [candidate.recordingId],
    });
    if (Number(result.rowsAffected) !== 1) return false;
    await tx.execute("UPDATE classification_migration_meta SET revision=revision+1 WHERE id=1");
    return true;
  });
  if (!claimed) return true;
  try {
    await processClaimedRecording(candidate.recordingId, candidate.sourceKey, candidate.sourceRevision);
  } catch (error) {
    await finish(candidate.recordingId, candidate.sourceRevision, "failed", "processing_error");
    throw error;
  }
  return true;
}

async function processClaimedRecording(recordingId: string, sourceKey: string, sourceRevision: number): Promise<void> {
  const sourcePath = sourceKey.startsWith("file:") ? sourceKey.slice(5) : null;
  if (!sourcePath) return finish(recordingId, sourceRevision, "limited", "missing_source");
  let sourceStat: Stats;
  try { sourceStat = await stat(sourcePath); } catch { return finish(recordingId, sourceRevision, "limited", "missing_source", sourcePath); }
  const migrationMeta = await readDb.select({ cutoffSessionId: classificationMigrationMeta.cutoffSessionId })
    .from(classificationMigrationMeta).where(eq(classificationMigrationMeta.id, 1)).get();
  const existing = await readDb.select({
    id: sessions.id,
    gameId: sessions.gameId,
    carId: sessions.carId,
    trackId: sessions.trackId,
    source: sessions.source,
  }).from(sessions).where(and(
    eq(sessions.rawFile, sourcePath),
    lte(sessions.id, migrationMeta?.cutoffSessionId ?? 0),
  )).orderBy(sessions.id).all();
  if (!existing.length) return finish(recordingId, sourceRevision, "failed", "source_changed", sourcePath, sourceStat);
  if (new Set(existing.map((session) => session.gameId)).size !== 1) return finish(recordingId, sourceRevision, "limited", "ambiguous_match", sourcePath, sourceStat);
  const gameId = existing[0]!.gameId as GameId;
  let game;
  try { game = getServerGame(gameId); } catch { return finish(recordingId, sourceRevision, "limited", "insufficient_evidence", sourcePath, sourceStat); }
  const capture = new CapturingDbAdapter();
  let deferred = false;
  let replay;
  try {
    replay = await detectCaptureLaps({
      rawFile: sourcePath,
      source: existing[0]!.source,
      gameId,
      carId: existing[0]!.carId,
      trackId: existing[0]!.trackId,
    }, game, capture, {
      allowLegacyFullFrames: true,
      onFrameBatch: async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        await classificationMigrationBarrier("duringDecodeBatch");
        deferred = isSessionActive();
        return !deferred;
      },
    });
    if (!replay && !deferred) throw new Error("Classification replay stopped without a deferral");
  } catch {
    return finish(recordingId, sourceRevision, "failed", "corrupt_source", sourcePath, sourceStat);
  }
  if (deferred || !replay) return deferRecording(recordingId, "active_capture");
  const existingLaps = await readDb.select().from(laps).where(inArray(laps.sessionId, existing.map((session) => session.id))).all();
  const detected = capture.laps;
  if (!existingLaps.length || !detected.length) return finish(recordingId, sourceRevision, "limited", "insufficient_evidence", sourcePath, sourceStat);
  const used = new Set<number>();
  const capturedToStoredSession = new Map<number, number>();
  const changes: {
    id: number;
    classification: string | null;
    isValid: boolean;
    invalidReason: string | null;
    expectedClassification: string | null;
    expectedIsValid: boolean;
    expectedInvalidReason: string | null;
  }[] = [];
  for (const detectedLap of detected) {
    const capturedSession = capture.sessions[detectedLap.sessionId - 1];
    if (!capturedSession) return finish(recordingId, sourceRevision, "limited", "ambiguous_match", sourcePath, sourceStat);
    const legacyFrameCount = replay.ownedCloseLaps.has(detectedLap) ? detectedLap.rawFrameCount + 1 : null;
    const matches = existingLaps.filter((lap) =>
      !used.has(lap.id) &&
      lap.rawByteOffset != null &&
      lap.rawByteOffset === detectedLap.rawByteOffset &&
      (lap.rawFrameCount === detectedLap.rawFrameCount || lap.rawFrameCount === legacyFrameCount)
    );
    if (matches.length !== 1) return finish(recordingId, sourceRevision, "limited", "ambiguous_match", sourcePath, sourceStat);
    const matchedLap = matches[0]!;
    const owner = existing.find((session) => session.id === matchedLap.sessionId);
    if (!owner) return finish(recordingId, sourceRevision, "limited", "ambiguous_match", sourcePath, sourceStat);
    const mappedOwner = capturedToStoredSession.get(detectedLap.sessionId);
    if (mappedOwner !== undefined && mappedOwner !== owner.id) {
      return finish(recordingId, sourceRevision, "limited", "ambiguous_match", sourcePath, sourceStat);
    }
    const hasIdentity = (value: string | null) => value !== null && value !== "" && value !== "0" && value !== "unknown";
    if ((hasIdentity(capturedSession.carId) && hasIdentity(owner.carId) && capturedSession.carId !== owner.carId) ||
      (hasIdentity(capturedSession.trackId) && hasIdentity(owner.trackId) && capturedSession.trackId !== owner.trackId)) {
      return finish(recordingId, sourceRevision, "limited", "ambiguous_match", sourcePath, sourceStat);
    }
    capturedToStoredSession.set(detectedLap.sessionId, owner.id);
    used.add(matchedLap.id);
    const isLegacyCategoryReason = matchedLap.invalidReason !== null &&
      LEGACY_CATEGORY_BY_REASON[matchedLap.invalidReason] !== undefined;
    const isGridStartClosureReason = detectedLap.classification === "grid_start" &&
      matchedLap.invalidReason === "start/end positions too far apart";
    const preserveExistingDecision = !isLegacyCategoryReason && !isGridStartClosureReason &&
      (!matchedLap.isValid || matchedLap.invalidReason !== null);
    if (hasKnownClassificationOutcome(detectedLap)) {
      changes.push({
        id: matchedLap.id,
        classification: detectedLap.classification,
        isValid: preserveExistingDecision ? matchedLap.isValid : detectedLap.isValid,
        invalidReason: preserveExistingDecision ? matchedLap.invalidReason : detectedLap.invalidReason,
        expectedClassification: matchedLap.classification,
        expectedIsValid: matchedLap.isValid,
        expectedInvalidReason: matchedLap.invalidReason,
      });
    }
  }
  if (used.size !== existingLaps.length) return finish(recordingId, sourceRevision, "limited", "ambiguous_match", sourcePath, sourceStat);
  if (detected.some((lap) => !hasKnownClassificationOutcome(lap))) {
    return finish(recordingId, sourceRevision, "limited", "insufficient_evidence", sourcePath, sourceStat);
  }

  let committed = false;
  const stalePublication = Symbol("stale classification publication");
  await classificationMigrationBarrier("beforeTransaction");
  await withSessionCaptureMaintenanceLock(async () => {
    if (isSessionActive()) {
      await deferRecording(recordingId, "active_capture");
      return;
    }
    let published: boolean;
    try {
      published = await withDatabaseTransaction(client, async (tx) => {
      const current = await tx.execute({
        sql: "SELECT source_revision FROM classification_migration_recordings WHERE recording_id=? AND state='running'",
        args: [recordingId],
      });
      if (!current.rows.length || Number(current.rows[0]!.source_revision) !== sourceRevision) throw stalePublication;
      await classificationMigrationBarrier("insideTransaction");
      const currentFile = await stat(sourcePath);
      if (classificationSourceSignature(currentFile) !== classificationSourceSignature(sourceStat)) throw stalePublication;
      for (const change of changes) {
        const updated = await tx.execute({
          sql: `UPDATE laps SET classification=?,is_valid=?,invalid_reason=?
            WHERE id=? AND classification IS ? AND is_valid=? AND invalid_reason IS ?`,
          args: [
            change.classification, Number(change.isValid), change.invalidReason, change.id,
            change.expectedClassification, Number(change.expectedIsValid), change.expectedInvalidReason,
          ],
        });
        if (Number(updated.rowsAffected) !== 1) throw stalePublication;
      }
      const completed = await tx.execute({
        sql: "UPDATE classification_migration_recordings SET state='completed',reason=NULL,source_signature=?,result_revision=source_revision WHERE recording_id=? AND state='running' AND source_revision=?",
        args: [classificationSourceSignature(currentFile), recordingId, sourceRevision],
      });
      if (Number(completed.rowsAffected) !== 1) throw stalePublication;
      await tx.execute("UPDATE classification_migration_meta SET revision=revision+1 WHERE id=1");
      return true;
    });
    } catch (error) {
      if (error !== stalePublication) throw error;
      published = false;
    }
    if (!published) {
      await requeueRecording(recordingId, "source_changed");
      return;
    }
    committed = true;
  });
  if (!committed) return;
  await classificationMigrationBarrier("afterCommitBeforeAggregates");
  for (const session of existing) {
    wsManager.broadcastNotification({
      type: "lap-reprocessed",
      sessionId: session.id,
      lapsDetected: changes.length,
      lapsUpdated: changes.length,
      strategy: "in-place",
    });
  }
}

async function requeueRecording(recordingId: string, reason: "source_changed"): Promise<void> {
  await withDatabaseTransaction(client, async (tx) => {
    const updated = await tx.execute({
      sql: "UPDATE classification_migration_recordings SET state='pending',source_revision=source_revision+1,source_signature=NULL,reason=? WHERE recording_id=? AND state='running'",
      args: [reason, recordingId],
    });
    if (Number(updated.rowsAffected) > 0) await tx.execute("UPDATE classification_migration_meta SET revision=revision+1 WHERE id=1");
  });
}

async function deferRecording(recordingId: string, reason: "active_capture"): Promise<void> {
  await withDatabaseTransaction(client, async (tx) => {
    const updated = await tx.execute({
      sql: "UPDATE classification_migration_recordings SET state='pending',source_signature=NULL,reason=? WHERE recording_id=? AND state='running'",
      args: [reason, recordingId],
    });
    if (Number(updated.rowsAffected) > 0) await tx.execute("UPDATE classification_migration_meta SET revision=revision+1 WHERE id=1");
  });
}

async function finish(
  recordingId: string,
  sourceRevision: number,
  state: "limited" | "failed",
  reason: "missing_source" | "insufficient_evidence" | "corrupt_source" | "ambiguous_match" | "source_changed" | "processing_error",
  sourcePath?: string,
  originalStat?: Stats,
): Promise<void> {
  const currentStat = sourcePath ? await stat(sourcePath).catch(() => null) : null;
  await withDatabaseTransaction(client, async (tx) => {
    const current = await tx.execute({
      sql: "SELECT source_revision,state FROM classification_migration_recordings WHERE recording_id=?",
      args: [recordingId],
    });
    if (!current.rows.length || current.rows[0]!.state !== "running") return;
    const revision = Number(current.rows[0]!.source_revision);
    let sourceChanged = false;
    if (sourcePath) {
      sourceChanged = originalStat
        ? currentStat === null || classificationSourceSignature(currentStat) !== classificationSourceSignature(originalStat)
        : currentStat !== null;
    }
    const stale = revision !== sourceRevision || sourceChanged;
    const updated = await tx.execute({
      sql: `UPDATE classification_migration_recordings
        SET state=?,reason=?,source_signature=NULL,source_revision=source_revision+?
        WHERE recording_id=? AND state='running' AND source_revision=?`,
      args: [stale ? "pending" : state, stale ? "source_changed" : reason,
        sourceChanged && revision === sourceRevision ? 1 : 0, recordingId, revision],
    });
    if (Number(updated.rowsAffected) > 0) await tx.execute("UPDATE classification_migration_meta SET revision=revision+1 WHERE id=1");
  });
}

const IDLE_POLL_MS = 5_000;
const MAX_IDLE_POLLS_BETWEEN_SCANS = 12;

export function createInventoryScanBackoff() {
  let polls = 0;
  let pollsPerScan = 1;
  return {
    poll: () => ++polls >= pollsPerScan,
    scanned(changed: boolean) {
      polls = 0;
      pollsPerScan = changed ? 1 : Math.min(pollsPerScan * 2, MAX_IDLE_POLLS_BETWEEN_SCANS);
    },
    reset() {
      polls = 0;
      pollsPerScan = 1;
    },
  };
}

export interface ClassificationMigrationWorkerHandle {
  stop(): Promise<void>;
}

export function startClassificationMigrationWorker(options: { resetInterrupted?: boolean } = {}): ClassificationMigrationWorkerHandle {
  let inventoryReconciled = false;
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let activeRun: Promise<void>;
  let sourceSweepPending = false;
  let published: ClassificationMigrationStatus | undefined;
  const scanBackoff = createInventoryScanBackoff();
  const publishStatus = async (): Promise<boolean> => {
    const status = await getClassificationMigrationStatus();
    const changed = status.revision !== published?.revision || status.aggregatesPending !== published.aggregatesPending;
    wsManager.setClassificationMigrationStatusNotification({ type: "classification-migration-status", ...status });
    published = status;
    return changed;
  };
  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => { timer = undefined; activeRun = run(); }, delayMs);
    timer.unref?.();
  };
  const reconcileStartupInventory = async (): Promise<void> => {
    await withSessionCaptureMaintenanceLock(() => reconcileClassificationMigrationInventory({ resetInterrupted: options.resetInterrupted }));
    inventoryReconciled = true;
    sourceSweepPending = await invalidateStaleCompletedClassificationSources(isSessionActive);
    await publishStatus();
  };
  const checkIdleInventory = async (): Promise<void> => {
    const scanDue = scanBackoff.poll();
    if (scanDue) await withSessionCaptureMaintenanceLock(() => reconcileClassificationMigrationInventory());
    const sweepDue = scanDue || sourceSweepPending;
    if (sweepDue) sourceSweepPending = await invalidateStaleCompletedClassificationSources(isSessionActive);
    if (!sweepDue && !published?.aggregatesPending) return;
    const changed = await publishStatus();
    if (scanDue) scanBackoff.scanned(changed);
    else if (changed) scanBackoff.reset();
  };
  const run = async (): Promise<void> => {
    if (isSessionActive()) {
      schedule(1_000);
      return;
    }
    try {
      if (!inventoryReconciled) {
        await reconcileStartupInventory();
        schedule(published?.pending ? 0 : IDLE_POLL_MS);
      } else if (await processNextClassificationRecording()) {
        scanBackoff.reset();
        await publishStatus();
        schedule(0);
      } else {
        await checkIdleInventory();
        schedule(IDLE_POLL_MS);
      }
    } catch (error) {
      console.error("[ClassificationMigration] Worker attempt failed:", error);
      schedule(IDLE_POLL_MS);
    }
  };
  setClassificationMigrationWake(() => {
    if (!timer) return;
    clearTimeout(timer);
    schedule(0);
  });
  activeRun = run();
  return {
    async stop() {
      stopped = true;
      setClassificationMigrationWake(undefined);
      clearTimeout(timer);
      await activeRun;
    },
  };
}
