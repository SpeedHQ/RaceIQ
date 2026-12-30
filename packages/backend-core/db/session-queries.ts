import { MOTEC_SESSION_SOURCE } from "@raceiq/shared/integrations/motec";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import { paceLapCondition } from "@raceiq/db/lap-eligibility";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { DASHBOARD_PROCESSOR_VERSION } from "./dashboard-summary-queries";
import { createHash, randomUUID } from "node:crypto";
import { rm, stat } from "node:fs/promises";
import type { Stats } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getLapById } from "./lap-read-queries";
import { cacheDelete } from "./telemetry-replay-storage";
import { eq, desc, and, or, sql, inArray, notInArray, isNull, isNotNull, ne, lt, lte, asc, gt, notExists, exists } from "drizzle-orm";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { db, readDb } from "@raceiq/db";
import type { Transaction } from "@libsql/client";
import { executeTransactionStatement } from "@raceiq/db/transaction-statements";
import { sessions, laps, sessionResults, pitEvents, sessionCaptureSplitJobs, liveCaptures, localAccountOwner, nativeGameIdentities, nativeCarIdentities, nativeTrackIdentities, strategyStints, strategyHistoryRevisions, pitEstimates, classificationMigrationMeta, classificationMigrationRecordings, dashboardSessionSummaries, dashboardSessionSectors, dashboardSummaryState } from "@raceiq/db/schema";
import { hasCaptureFailure, removeCaptureFailure } from "../session-capture/capture-failure";
import { withSessionCaptureMaintenanceLock } from "../session-capture/maintenance-lock";
import type { SessionEventBoundary, SessionMeta, SessionOwnership, SessionRecapEvidence, SessionCaptureSplitPhase, SessionCaptureSplitErrorCode, ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { TelemetryVersionIdentity } from "@raceiq/shared/telemetry/version";
import { invalidateClassificationMigrationSource } from "../session-capture/classification-migration";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";
import type { RecapLapInput, RecapSessionInput } from "../lap-analysis/recap";
import { recapWeather, type TrackConditions } from "../ai/track-conditions";
import { getLMUTrack } from "@raceiq/game-lmu-metadata/catalog";
import { deleteOrphanedRacingLines, getRacingLineKeysForSession } from "@raceiq/db/racing-line-cache-queries";
import { removeRacingLineSvg } from "../racing-line/svg";
import { wsManager } from "../runtime/websocket-manager";
import type { SessionCaptureSplitStatus } from "@raceiq/shared/racing/sessions/types";
import type { PublishedManifest, LapWindow } from "@raceiq/capture-splitting";
import { getRecordingInstallationId } from "@raceiq/db/recording-origin";
import { RACE_RESULT_PROCESSOR_ID } from "../race-results/processor";
import { clearCaptureManifestCache, loadCaptureManifest } from "../session-capture/source-loader";
import { recoverLiveCaptureStorage } from "../session-capture/live-recovery";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import type { StrategyHistoryUpdatedMessage } from "@raceiq/shared/racing/live/strategy";
import { raceStrategyRuntime } from "../telemetry/race-strategy-ports";
import { mergeLapProcessingMetadata } from "@raceiq/db/lap-meta";
import { canonicalLmuOpponentSourcePath, getLmuOpponentProcessingBySource, revokeLmuOpponentIndex } from "../session-capture/lmu-opponent-index-runtime";

export interface SessionCaptureSplitWork {
  sessionId: number;
  jobId: string;
  attemptId: number;
  sourceRevision: string;
  sourcePath: string;
  gameId: GameId;
  carId: string;
  trackId: string;
  windows: LapWindow[];
  ownership: SessionOwnership;
  captureManifestFile?: string | null;
  captureLayoutVersion?: number | null;
  captureArchiveFile?: string | null;
  captureFormatVersion?: number | null;
  currentRawFile?: string | null;

}

export const recordedLapSelection = {
  id: laps.id, lapNumber: laps.lapNumber, rawByteOffset: laps.rawByteOffset, rawFrameCount: laps.rawFrameCount,
  lapGuid: laps.lapGuid, driverAttribution: laps.driverAttribution, driverAttributionStints: laps.driverAttributionStints,
  sourceClockDomain: laps.sourceClockDomain, sourceLapStartMs: laps.sourceLapStartMs, sourceLapEndMs: laps.sourceLapEndMs,
};
type RecordedLap = Pick<typeof laps.$inferSelect, keyof typeof recordedLapSelection>;
type RecordedSource = Pick<typeof sessions.$inferSelect, "originalActivityId" | "originalSourceRevision">;

/** The split source revision hashes these windows, so every caller must pass the same lap columns and session identity. */
export function recordedLapWindows(rows: readonly RecordedLap[], source: RecordedSource | undefined): LapWindow[] {
  return rows.filter((lap) => lap.rawByteOffset != null && lap.rawFrameCount != null && lap.rawFrameCount > 0)
    .map((lap) => captureLapWindow(lap, source))
    .sort((a, b) => a.startByteOffset - b.startByteOffset);
}

async function notifySessionCaptureSplitStatus(sessionId: number): Promise<void> {
  try {
    const job = await readDb.select({
      jobId: sessionCaptureSplitJobs.jobId,
      attemptId: sessionCaptureSplitJobs.attemptId,
      sequence: sessionCaptureSplitJobs.sequence,
      phase: sessionCaptureSplitJobs.status,
      processedSourceFrames: sessionCaptureSplitJobs.processedSourceFrames,
      totalSourceFrames: sessionCaptureSplitJobs.totalSourceFrames,
      completedLapArtifacts: sessionCaptureSplitJobs.completedLapArtifacts,
      totalLapArtifacts: sessionCaptureSplitJobs.totalLapArtifacts,
      errorCode: sessionCaptureSplitJobs.errorCode,
    }).from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).get();
    if (!job) return;
    const status: SessionCaptureSplitStatus = {
      sessionId, jobId: job.jobId, attemptId: job.attemptId, sequence: job.sequence,
      phase: job.phase as SessionCaptureSplitPhase,
      ...(job.processedSourceFrames == null ? {} : { processedSourceFrames: job.processedSourceFrames }),
      ...(job.totalSourceFrames == null ? {} : { totalSourceFrames: job.totalSourceFrames }),
      completedLapArtifacts: job.completedLapArtifacts, totalLapArtifacts: job.totalLapArtifacts,
      ...(job.errorCode == null ? {} : { errorCode: job.errorCode as SessionCaptureSplitErrorCode }),
    };
    wsManager.broadcastSessionCaptureSplitProgress(status);
  } catch (error) {
    // Delivery failure cannot undo a committed publication or remove its artifacts.
    // Clients reload authoritative snapshots when reconnecting.
    console.error(`[CaptureSplit] Committed status notification failed for session ${sessionId}:`, error);
  }
}

function captureLapWindow(lap: RecordedLap, source: RecordedSource | undefined): LapWindow {
  return {
    lapId: String(lap.id), lapNumber: lap.lapNumber, startByteOffset: lap.rawByteOffset!, frameCount: lap.rawFrameCount!,
    ...(lap.lapGuid == null ? {} : { lapGuid: lap.lapGuid }),
    ...(source?.originalActivityId == null ? {} : { originalActivityId: source.originalActivityId }),
    ...(source?.originalSourceRevision == null ? {} : { originalSourceRevision: source.originalSourceRevision }),
    ...(lap.driverAttribution == null ? {} : { driverAttribution: lap.driverAttribution }),
    ...(lap.driverAttributionStints == null ? {} : { driverAttributionStints: lap.driverAttributionStints }),
    ...(lap.sourceClockDomain == null ? {} : { sourceClockDomain: lap.sourceClockDomain }),
    ...(lap.sourceLapStartMs == null ? {} : { sourceLapStartMs: lap.sourceLapStartMs }),
    ...(lap.sourceLapEndMs == null ? {} : { sourceLapEndMs: lap.sourceLapEndMs }),
  };
}

/** Queue an eligible closed BIN; ownership and provenance do not alter frame ownership. */
export async function enqueueSessionCaptureSplit(sessionId: number): Promise<boolean> {
  return withSessionCaptureMaintenanceLock(async () => {
    const row = await readDb.select({
      rawFile: sessions.rawFile, gameId: sessions.gameId, carId: sessions.carId, trackId: sessions.trackId,
      captureLayoutVersion: sessions.captureLayoutVersion, captureManifestFile: sessions.captureManifestFile,
      captureArchiveFile: sessions.captureArchiveFile,
      originalActivityId: sessions.originalActivityId,
      originalSourceRevision: sessions.originalSourceRevision,
    }).from(sessions).where(eq(sessions.id, sessionId)).get();
    const liveCapture = await readDb.select({ status: liveCaptures.status }).from(liveCaptures)
      .where(eq(liveCaptures.sessionId, sessionId)).get();
    if (liveCapture && ["recording", "finalizing", "recovering"].includes(liveCapture.status)) return false;
    if (row?.captureLayoutVersion === 1 || row?.captureLayoutVersion === 3) return false;
    if (row?.captureLayoutVersion === 2 && !row.rawFile) {
      console.warn(`[CaptureSplit] Session ${sessionId} cannot migrate to per-lap files: retained source recording is unavailable; existing bundle is preserved.`);
    }
    if (!row?.rawFile || (row.captureLayoutVersion !== null && row.captureLayoutVersion !== 2) ||
        !(row.rawFile.endsWith(".bin") || row.rawFile.endsWith(".bin.gz"))) return false;
    const lapRows = await readDb.select(recordedLapSelection).from(laps).where(eq(laps.sessionId, sessionId)).all();
    const windows = recordedLapWindows(lapRows, row);
    if (windows.length !== lapRows.length || windows.length === 0) return false;
    for (let i = 0; i < windows.length; i++) {
      const current = windows[i]!;
      if (!Number.isSafeInteger(current.startByteOffset) || current.startByteOffset < 0 ||
          !Number.isSafeInteger(current.frameCount) || current.frameCount < 1 ||
          !Number.isSafeInteger(current.lapNumber) || current.lapNumber < 0 ||
          (i > 0 && windows[i - 1]!.startByteOffset >= current.startByteOffset)) return false;
    }
    let info: Stats;
    try {
      info = await stat(row.rawFile);
    } catch {
      if (row.captureLayoutVersion === 2) {
        console.warn(`[CaptureSplit] Session ${sessionId} cannot migrate to per-lap files: retained source recording is unavailable; existing bundle is preserved.`);
      }
      return false;
    }
    if (!info.isFile() || info.size === 0) return false;
    const sourceRevision = getSessionCaptureSourceRevision(info, windows, row.gameId);
    const sourcePath = row.rawFile;
    const result = await withDatabaseWrite(() => db.insert(sessionCaptureSplitJobs).values({
      sessionId, jobId: randomUUID(), attemptId: 1, sequence: 0, pendingSourceRevision: sourceRevision,
      sourcePath, stagingPath: null,
      status: "queued", totalLapArtifacts: windows.length, completedLapArtifacts: 0,
    }).onConflictDoUpdate({
      target: sessionCaptureSplitJobs.sessionId,
      set: {
        jobId: randomUUID(), attemptId: 1, sequence: 0, pendingSourceRevision: sourceRevision,
        sourcePath, stagingPath: null, status: "queued", errorCode: null, errorMessage: null,
        processedSourceFrames: null, totalSourceFrames: null, completedLapArtifacts: 0,
        totalLapArtifacts: windows.length, updatedAt: new Date().toISOString(),
      },
      where: or(
        and(inArray(sessionCaptureSplitJobs.status, ["failed", "ready", "queued"]), sql`${sessionCaptureSplitJobs.sourcePath} <> ${row.rawFile}`),
        and(eq(sessionCaptureSplitJobs.status, "failed"), or(
          sql`${sessionCaptureSplitJobs.errorCode} <> 'worker-failed'`,
          sql`${sessionCaptureSplitJobs.pendingSourceRevision} <> ${sourceRevision}`,
        )),
        and(or(eq(sessionCaptureSplitJobs.status, "ready"), eq(sessionCaptureSplitJobs.status, "queued")),
          sql`${sessionCaptureSplitJobs.pendingSourceRevision} <> ${sourceRevision}`),
        row.captureLayoutVersion === 2 ? eq(sessionCaptureSplitJobs.status, "ready") : undefined,
      ),
    }).run());
    if (result.rowsAffected > 0) await notifySessionCaptureSplitStatus(sessionId);
    return result.rowsAffected > 0;
  });
}

function splitAttemptHasStatus(work: SessionCaptureSplitWork, status: typeof sessionCaptureSplitJobs.$inferSelect.status) {
  return and(
    eq(sessionCaptureSplitJobs.sessionId, work.sessionId),
    eq(sessionCaptureSplitJobs.jobId, work.jobId),
    eq(sessionCaptureSplitJobs.attemptId, work.attemptId),
    eq(sessionCaptureSplitJobs.pendingSourceRevision, work.sourceRevision),
    eq(sessionCaptureSplitJobs.status, status),
  );
}

export async function claimSessionCaptureSplitJob(work: SessionCaptureSplitWork): Promise<boolean> {
  const result = await withDatabaseWrite(() => db.update(sessionCaptureSplitJobs).set({
    status: "splitting", sequence: sql`${sessionCaptureSplitJobs.sequence} + 1`, updatedAt: new Date().toISOString(),
  }).where(splitAttemptHasStatus(work, "queued")).run());
  if (result.rowsAffected === 1) await notifySessionCaptureSplitStatus(work.sessionId);
  return result.rowsAffected === 1;
}

export async function setSessionCaptureSplitStagingPath(work: SessionCaptureSplitWork, stagingPath: string): Promise<boolean> {
  const result = await withDatabaseWrite(() => db.update(sessionCaptureSplitJobs).set({ stagingPath }).where(splitAttemptHasStatus(work, "splitting")).run());
  return result.rowsAffected === 1;
}

export async function failSessionCaptureSplitJob(work: SessionCaptureSplitWork, errorCode: string, errorMessage: string): Promise<void> {
  const result = await withDatabaseWrite(() => db.update(sessionCaptureSplitJobs).set({
    status: "failed", sequence: sql`${sessionCaptureSplitJobs.sequence} + 1`, errorCode, errorMessage: errorMessage.slice(0, 2000), updatedAt: new Date().toISOString(),
  }).where(and(eq(sessionCaptureSplitJobs.sessionId, work.sessionId), eq(sessionCaptureSplitJobs.jobId, work.jobId),
    eq(sessionCaptureSplitJobs.attemptId, work.attemptId), eq(sessionCaptureSplitJobs.pendingSourceRevision, work.sourceRevision),
    or(eq(sessionCaptureSplitJobs.status, "splitting"), eq(sessionCaptureSplitJobs.status, "verifying"), eq(sessionCaptureSplitJobs.status, "publishing")))).run());
  if (result.rowsAffected === 1) await notifySessionCaptureSplitStatus(work.sessionId);
}


export async function validateSessionCaptureSplitRevision(work: SessionCaptureSplitWork): Promise<boolean> {
  const session = await readDb.select({
    rawFile: sessions.rawFile, gameId: sessions.gameId, captureLayoutVersion: sessions.captureLayoutVersion,
    captureManifestFile: sessions.captureManifestFile, captureArchiveFile: sessions.captureArchiveFile,
    originalActivityId: sessions.originalActivityId,
    originalSourceRevision: sessions.originalSourceRevision,
  }).from(sessions).where(eq(sessions.id, work.sessionId)).get();
  if (session?.rawFile !== work.sourcePath || session.gameId !== work.gameId ||
      session.captureLayoutVersion !== work.captureLayoutVersion ||
      session.captureManifestFile !== work.captureManifestFile || session.captureArchiveFile !== work.captureArchiveFile) return false;
  const rows = await readDb.select(recordedLapSelection).from(laps).where(eq(laps.sessionId, work.sessionId)).all();
  const windows = recordedLapWindows(rows, session);
  if (windows.length !== rows.length || JSON.stringify(windows) !== JSON.stringify(work.windows)) return false;
  const info = await stat(work.sourcePath);
  return info.isFile() && getSessionCaptureSourceRevision(info, windows, session.gameId) === work.sourceRevision;
}

export function getSessionCaptureSourceRevision(info: Stats, windows: SessionCaptureSplitWork["windows"], gameId: string): string {
  return createHash("sha256").update(`${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${gameId}\n${JSON.stringify(windows)}`).digest("hex");
}
export async function publishSessionCaptureSplit(
  work: SessionCaptureSplitWork,
  manifestPath: string,
  manifest: PublishedManifest,
  signal?: AbortSignal,
): Promise<boolean> {
  if (manifest.version !== 3 || manifest.gameId !== work.gameId || manifest.sourceRevision !== work.sourceRevision) return false;
  const persisted = await loadCaptureManifest(manifestPath);
  if (JSON.stringify(persisted) !== JSON.stringify(manifest)) return false;
  const chunks = manifest.chunks;
  const publicationFiles = await Promise.all(
    [manifestPath, ...chunks.map((chunk) => join(dirname(manifestPath), chunk.path))].map(async (path) => {
      try { return (await stat(path)).isFile(); } catch { return false; }
    }),
  );
  if (publicationFiles.some((isFile) => !isFile)) return false;
  let sourceInfo: Stats;
  try { sourceInfo = await stat(work.sourcePath); } catch { return false; }
  if (!sourceInfo.isFile() || getSessionCaptureSourceRevision(sourceInfo, work.windows, work.gameId) !== work.sourceRevision) return false;
  signal?.throwIfAborted();
  const published = await withDatabaseWrite(() => db.transaction(async (tx) => {
    const job = await tx.select({ status: sessionCaptureSplitJobs.status }).from(sessionCaptureSplitJobs).where(splitAttemptHasStatus(work, "publishing")).get();
    const session = await tx.select({
      rawFile: sessions.rawFile, gameId: sessions.gameId, captureLayoutVersion: sessions.captureLayoutVersion,
      captureManifestFile: sessions.captureManifestFile, captureArchiveFile: sessions.captureArchiveFile,
      originalActivityId: sessions.originalActivityId,
      originalSourceRevision: sessions.originalSourceRevision,
    }).from(sessions).where(eq(sessions.id, work.sessionId)).get();
    const currentRows = await tx.select(recordedLapSelection).from(laps).where(eq(laps.sessionId, work.sessionId)).all();
    const currentWindows = recordedLapWindows(currentRows, session);
    if (!job || session?.rawFile !== work.sourcePath || session.gameId !== work.gameId ||
        session.captureLayoutVersion !== work.captureLayoutVersion ||
        session.captureManifestFile !== work.captureManifestFile || session.captureArchiveFile !== work.captureArchiveFile ||
        currentWindows.length !== currentRows.length || JSON.stringify(currentWindows) !== JSON.stringify(work.windows)) return false;
    const lapChunks = chunks.filter((chunk) => chunk.lapId != null);
    const expectedLapIds = new Set(work.windows.map((window) => window.lapId));
    if (lapChunks.length !== expectedLapIds.size || lapChunks.some((chunk) => !expectedLapIds.has(chunk.lapId!)) ||
        new Set(lapChunks.map((chunk) => chunk.lapId)).size !== expectedLapIds.size) return false;
    for (const chunk of lapChunks) {
      if (chunk.ownedFrameByteOffset == null || chunk.ownedFrameCount == null) return false;
      const lapId = Number(chunk.lapId);
      if (!Number.isSafeInteger(lapId)) return false;
      const updated = await tx.update(laps).set({
        captureChunkId: chunk.id, sourceFrameStart: null, sourceFrameCount: chunk.ownedFrameCount,
      }).where(and(eq(laps.id, lapId), eq(laps.sessionId, work.sessionId))).run();
      if (updated.rowsAffected !== 1) throw new Error(`Lap ${lapId} changed during split publication`);
    }
    const sessionUpdated = await tx.update(sessions).set({
      captureLayoutVersion: 1, captureManifestFile: manifestPath, captureArchiveFile: null,
    }).where(and(eq(sessions.id, work.sessionId), eq(sessions.rawFile, work.sourcePath),
      eq(sessions.gameId, work.gameId), work.captureLayoutVersion == null
        ? isNull(sessions.captureLayoutVersion)
        : eq(sessions.captureLayoutVersion, work.captureLayoutVersion),
      work.captureManifestFile == null ? isNull(sessions.captureManifestFile) : eq(sessions.captureManifestFile, work.captureManifestFile),
      work.captureArchiveFile == null ? isNull(sessions.captureArchiveFile) : eq(sessions.captureArchiveFile, work.captureArchiveFile))).run();
    if (sessionUpdated.rowsAffected !== 1) throw new Error("Session source changed during split publication");
    const jobUpdated = await tx.update(sessionCaptureSplitJobs).set({
      status: "ready", sequence: sql`${sessionCaptureSplitJobs.sequence} + 1`, stagingPath: null, completedLapArtifacts: lapChunks.length,
    }).where(splitAttemptHasStatus(work, "publishing")).run();
    if (jobUpdated.rowsAffected !== 1) throw new Error("Split job attempt changed during publication");
    signal?.throwIfAborted();
    return true;
  }));
  if (published) {
    clearCaptureManifestCache(manifestPath);
    for (const window of work.windows) cacheDelete(Number(window.lapId));
    await notifySessionCaptureSplitStatus(work.sessionId);
  }
  return published;
}

/** Startup repairs missed close enqueue and fences interrupted attempts with a new identity. */
export async function recoverSessionCaptureSplitJobs(): Promise<void> {
  await recoverLiveCaptureStorage();
  const interrupted = await readDb.select({
    sessionId: sessionCaptureSplitJobs.sessionId, attemptId: sessionCaptureSplitJobs.attemptId,
    stagingPath: sessionCaptureSplitJobs.stagingPath,
  }).from(sessionCaptureSplitJobs).where(or(
    eq(sessionCaptureSplitJobs.status, "splitting"),
    eq(sessionCaptureSplitJobs.status, "verifying"),
    eq(sessionCaptureSplitJobs.status, "publishing"),
  )).all();
  for (const { sessionId, attemptId, stagingPath } of interrupted) {
    if (stagingPath) {
      const publications = await readDb.select({
        rawFile: sessions.rawFile, manifestFile: sessions.captureManifestFile, archiveFile: sessions.captureArchiveFile,
      }).from(sessions).all();
      const references = publications.flatMap((row) => [row.rawFile, row.manifestFile, row.archiveFile])
        .filter((path): path is string => path != null).map((path) => resolve(path));
      const candidates = stagingPath.endsWith(".staging") ? [stagingPath, stagingPath.slice(0, -8)] : [stagingPath];
      for (const candidate of candidates) {
        if (!isOwnedSessionRawFile(candidate) || references.some((path) => {
          const rel = relative(resolve(candidate), path);
          return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
        })) continue;
        await rm(candidate, { recursive: true, force: true }).catch(() => undefined);
        clearCaptureManifestCache();
      }
    }
    const reset = {
      sequence: 0, stagingPath: null, processedSourceFrames: null, totalSourceFrames: null,
      completedLapArtifacts: 0, updatedAt: new Date().toISOString(),
    };
    if (attemptId >= 3) {
      await withDatabaseWrite(() => db.update(sessionCaptureSplitJobs).set({
        ...reset, sequence: sql`${sessionCaptureSplitJobs.sequence} + 1`,
        status: "failed", errorCode: "worker-failed", errorMessage: "Interrupted split exceeded retry limit",
      }).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).run());
      await notifySessionCaptureSplitStatus(sessionId);
    } else {
      await withDatabaseWrite(() => db.update(sessionCaptureSplitJobs).set({
        ...reset, attemptId: sql`${sessionCaptureSplitJobs.attemptId} + 1`,
        status: "queued", errorCode: null, errorMessage: null,
      }).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).run());
      await notifySessionCaptureSplitStatus(sessionId);
    }
  }
  const candidates = await readDb.select({ id: sessions.id }).from(sessions)
    .where(or(isNull(sessions.captureLayoutVersion), eq(sessions.captureLayoutVersion, 2)))
    .all();
  for (const { id } of candidates) await enqueueSessionCaptureSplit(id);
}

export async function getQueuedSessionCaptureSplitJobs(includeFailed = false): Promise<SessionCaptureSplitWork[]> {
  const jobs = await readDb.select({
    sessionId: sessionCaptureSplitJobs.sessionId, jobId: sessionCaptureSplitJobs.jobId,
    attemptId: sessionCaptureSplitJobs.attemptId, sourceRevision: sessionCaptureSplitJobs.pendingSourceRevision,
    sourcePath: sessionCaptureSplitJobs.sourcePath, gameId: sessions.gameId, carId: sessions.carId, trackId: sessions.trackId,
    ownership: sessions.ownership, captureFormatVersion: sessions.captureFormatVersion,
    captureLayoutVersion: sessions.captureLayoutVersion, captureArchiveFile: sessions.captureArchiveFile,
    currentRawFile: sessions.rawFile, captureManifestFile: sessions.captureManifestFile,
    originalActivityId: sessions.originalActivityId,
    originalSourceRevision: sessions.originalSourceRevision,
  }).from(sessionCaptureSplitJobs).innerJoin(sessions, eq(sessions.id, sessionCaptureSplitJobs.sessionId))
    .where(and(
      includeFailed
        ? inArray(sessionCaptureSplitJobs.status, ["queued", "failed"])
        : eq(sessionCaptureSplitJobs.status, "queued"),
      or(isNull(sessions.captureLayoutVersion), eq(sessions.captureLayoutVersion, 2)),
    )).orderBy(asc(sessionCaptureSplitJobs.sessionId)).all();
  const result: SessionCaptureSplitWork[] = [];
  for (const job of jobs) {
    const lapRows = await readDb.select(recordedLapSelection).from(laps).where(eq(laps.sessionId, job.sessionId)).all();
    const windows = recordedLapWindows(lapRows, job);
    if (windows.length !== lapRows.length || windows.length === 0) continue;
    result.push({ ...job, gameId: job.gameId as GameId, windows, captureLayoutVersion: job.captureLayoutVersion,
      captureArchiveFile: job.captureArchiveFile });
  }
  return result;
}

export type SessionSourceOrigin =
  | { kind: "native_capture" }
  | { kind: "portable_import"; originalActivityId: string }
  | { kind: "imported"; originalActivityId?: string }
  | { kind: "unknown" };

export async function insertSession(
  carId: string,
  trackId: string,
  gameId: GameId,
  sessionType?: string,
  versionIdentity?: TelemetryVersionIdentity,
  ownership?: SessionOwnership,
  sourceOrigin: SessionSourceOrigin = { kind: "unknown" },
  sourceEventId?: string | null,
): Promise<number> {
  const sessionOwnership = ownership ?? "mine";
  const nativeOrigin = sourceOrigin.kind === "native_capture" && sessionOwnership === "mine";
  const recordingOrigin = nativeOrigin ? "native_capture" : sourceOrigin.kind === "portable_import" || sourceOrigin.kind === "imported" ? "imported" : "unknown";
  const recordingInstallationId = nativeOrigin ? getRecordingInstallationId() : null;
  const originalActivityId = nativeOrigin ? randomUUID()
    : sourceOrigin.kind === "portable_import" || sourceOrigin.kind === "imported" ? sourceOrigin.originalActivityId ?? null : null;
  return withDatabaseWrite(() => db.transaction(async (tx) => {
    const owner = nativeOrigin
      ? await tx.select({ onlineUserId: localAccountOwner.onlineUserId }).from(localAccountOwner).where(eq(localAccountOwner.id, 1)).get()
      : undefined;
    const result = await tx
      .insert(sessions)
      .values({
        carId, trackId, gameId, sessionType, ownership: sessionOwnership,
        ownerUserId: nativeOrigin ? owner?.onlineUserId ?? null : null,
        originalActivityId,
        nativeCaptureOrigin: nativeOrigin,
        recordingOrigin,
        recordingInstallationId,
        sourceEventId,
        ...versionIdentity,
      })
      .returning({ id: sessions.id })
      .get();
    await tx.insert(nativeGameIdentities).values({ gameId }).onConflictDoNothing().run();
    await tx.insert(nativeTrackIdentities).values({ gameId, trackId }).onConflictDoNothing().run();
    await tx.insert(nativeCarIdentities).values({ gameId, carId }).onConflictDoNothing().run();
    return result.id;
  }), undefined, "session.insert");
}

/**
 * Update session metadata (e.g. session type discovered after session start).
 */

export async function updateSession(
  id: number,
  updates: { sessionType?: string; notes?: string | null }
): Promise<void> {
  await withDatabaseWrite(() => db.update(sessions).set(updates).where(eq(sessions.id, id)).run());
}

export async function fillSessionSourceEventId(sessionId: number, sourceEventId: string): Promise<void> {
  await withDatabaseWrite(() => db.update(sessions).set({ sourceEventId })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.sourceEventId))).run());
}

/** One parked height per session, so all its laps share the same suspension colors. */
export async function saveSessionSuspensionIdle(sessionId: number, suspensionIdle: SuspensionIdle, options: { onlyIfMissing?: boolean } = {}): Promise<void> {
  await withDatabaseWrite(() => db.update(sessions).set({ suspensionIdle })
    .where(and(eq(sessions.id, sessionId), options.onlyIfMissing ? isNull(sessions.suspensionIdle) : undefined)).run());
}

export async function setSessionEventBoundary(id: number, eventBoundary: SessionEventBoundary | null): Promise<boolean> {
  return withSessionCaptureMaintenanceLock(() => withDatabaseWrite(async () => {
    const result = await db.update(sessions).set({ eventBoundary }).where(eq(sessions.id, id)).run();
    return result.rowsAffected > 0;
  }));
}

export async function correctProvisionalAcEvoSessionType(sessionId: number, provisionalType: string | null, sessionType: string): Promise<void> {
  const stillProvisional = provisionalType === null ? isNull(sessions.sessionType) : eq(sessions.sessionType, provisionalType);
  await withDatabaseWrite(() => db.update(sessions).set({ sessionType })
    .where(and(eq(sessions.id, sessionId), eq(sessions.gameId, "ac-evo"), stillProvisional)).run());
}

async function readStrategyHistoryChanges(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  scopes: readonly { gameId: string; driverKey: string }[],
): Promise<StrategyHistoryUpdatedMessage[]> {
  const changes: StrategyHistoryUpdatedMessage[] = [];
  for (const scope of scopes) {
    const revision = await tx.select({ revision: strategyHistoryRevisions.revision }).from(strategyHistoryRevisions)
      .where(and(eq(strategyHistoryRevisions.gameId, scope.gameId), eq(strategyHistoryRevisions.driverKey, scope.driverKey))).get();
    changes.push({ type: "strategy-history-updated", gameId: GameIdSchema.parse(scope.gameId), driverKey: scope.driverKey, historyRevision: revision?.revision ?? 0 });
  }
  return changes;
}

export async function updateSessionCarTrack(
  sessionId: number,
  carId: string,
  trackId: string,
): Promise<boolean> {
  const result = await withDatabaseWrite(() => db.transaction(async (tx) => {
    const session = await tx.select({ gameId: sessions.gameId }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!session) return { changed: false, changes: [] };
    await tx.insert(nativeGameIdentities).values({ gameId: session.gameId }).onConflictDoNothing().run();
    await tx.insert(nativeTrackIdentities).values({ gameId: session.gameId, trackId }).onConflictDoNothing().run();
    await tx.insert(nativeCarIdentities).values({ gameId: session.gameId, carId }).onConflictDoNothing().run();
    const scopes = await tx.selectDistinct({ gameId: sessions.gameId, driverKey: strategyStints.driverKey })
      .from(strategyStints).innerJoin(sessions, eq(sessions.id, strategyStints.sessionId)).where(eq(sessions.id, sessionId)).all();
    const updated = await tx.update(sessions).set({ carId, trackId }).where(eq(sessions.id, sessionId)).run();
    const changes = await readStrategyHistoryChanges(tx, scopes);
    return { changed: updated.rowsAffected > 0, changes };
  }));
  if (result.changes.length) raceStrategyRuntime().publishHistory(result.changes);
  return result.changed;
}

export async function setSessionFavorite(id: number, favorite: boolean): Promise<boolean> {
  return withSessionCaptureMaintenanceLock(() => withDatabaseWrite(async () => {
    const result = await db.update(sessions).set({ isFavorite: favorite }).where(eq(sessions.id, id)).run();
    return result.rowsAffected > 0;
  }));
}

export async function setLapFavorite(id: number, favorite: boolean): Promise<boolean> {
  return withSessionCaptureMaintenanceLock(() => withDatabaseWrite(async () => {
    const result = await db.update(laps).set({ isFavorite: favorite }).where(eq(laps.id, id)).run();
    return result.rowsAffected > 0;
  }));
}

export async function updateSessionSource(sessionId: number, source: string): Promise<void> {
  await withDatabaseWrite(() => db.update(sessions).set({ source }).where(eq(sessions.id, sessionId)).run());
}

export async function updateSessionRawFile(
  sessionId: number,
  rawFile: string,
  lapDetectorVersion: string,
  versionIdentity?: TelemetryVersionIdentity,
  transaction?: Transaction,
  options: { preserveCaptureArtifacts?: boolean } = {},
): Promise<void> {
  const captureMetadata = !options.preserveCaptureArtifacts && rawFile.endsWith("manifest.json")
    ? { captureLayoutVersion: 1, captureManifestFile: rawFile, captureArchiveFile: null }
    : {};
  const previous = await readDb.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
  const query = db.update(sessions)
    .set({ rawFile, lapDetectorVersion, ...versionIdentity, ...captureMetadata })
    .where(eq(sessions.id, sessionId));
  if (transaction) {
    await executeTransactionStatement(transaction, query);
    return;
  }
  await withDatabaseWrite(() => query.run());
  if (previous?.rawFile && previous.rawFile !== rawFile) {
    await invalidateClassificationMigrationSource(previous.rawFile);
  }
  await invalidateClassificationMigrationSource(rawFile);
}
interface SessionCaptureSplitProgressUpdate {
  sessionId: number;
  jobId: string;
  attemptId: number;
  sourceRevision: string;
  sequence: number;
  phase: SessionCaptureSplitPhase;
  processedSourceFrames?: number;
  totalSourceFrames?: number;
  completedLapArtifacts: number;
  totalLapArtifacts: number;
  errorCode?: SessionCaptureSplitErrorCode;
}

/** Persist only the newest event for the current split attempt. */
export async function updateSessionCaptureSplitProgress(update: SessionCaptureSplitProgressUpdate): Promise<boolean> {
  const result = await withDatabaseWrite(() => db
    .update(sessionCaptureSplitJobs)
    .set({
      sequence: update.sequence,
      status: update.phase,
      ...(update.processedSourceFrames === undefined ? {} : { processedSourceFrames: update.processedSourceFrames }),
      ...(update.totalSourceFrames === undefined ? {} : { totalSourceFrames: update.totalSourceFrames }),
      completedLapArtifacts: update.completedLapArtifacts,
      totalLapArtifacts: update.totalLapArtifacts,
      errorCode: update.errorCode ?? null,
      updatedAt: new Date().toISOString(),
    })
    .where(and(
      eq(sessionCaptureSplitJobs.sessionId, update.sessionId),
      eq(sessionCaptureSplitJobs.jobId, update.jobId),
      eq(sessionCaptureSplitJobs.pendingSourceRevision, update.sourceRevision),
      eq(sessionCaptureSplitJobs.attemptId, update.attemptId),
      lt(sessionCaptureSplitJobs.sequence, update.sequence),
      or(
        eq(sessionCaptureSplitJobs.status, "splitting"),
        eq(sessionCaptureSplitJobs.status, "verifying"),
        eq(sessionCaptureSplitJobs.status, "publishing"),
      ),
    ))
    .run());
  if (result.rowsAffected > 0) await notifySessionCaptureSplitStatus(update.sessionId);
  return result.rowsAffected > 0;
}

/**
 * Aggregate lap stats scoped to an optional game. Uses SQL COUNT/SUM so
 * totals don't get capped by getLaps()'s 200-row limit — home-page game
 * cards and per-game pages now both report the full picture.
 */

/** Games whose telemetry carries a tyre compound channel. */
const COMPOUND_GAMES: GameId[] = ["f1-2025", "acc", "ac-evo", "lmu"];

/**
 * A session needs a full replay when any derived output is missing or outdated:
 * lap detector version, race result processor, or tyre compound.
 * Identity is not a staleness signal: a capture that lacks it would be replayed on every startup.
 * Historical captures below the classification cutoff are never stale.
 */
function staleSessionCondition(currentDetectorIds: string | string[], reprocessableGameIds: GameId[]) {
  const ids = Array.isArray(currentDetectorIds) ? currentDetectorIds : [currentDetectorIds];
  return and(
    gt(sessions.id, sql`coalesce((select ${classificationMigrationMeta.cutoffSessionId} from ${classificationMigrationMeta} where ${classificationMigrationMeta.id}=1), 0)`),
    notExists(db.select({ value: sql`1` }).from(classificationMigrationRecordings).where(eq(
      classificationMigrationRecordings.sourceKey,
      sql`CASE WHEN ${sessions.rawFile} IS NULL THEN 'session:' || ${sessions.id} ELSE 'file:' || ${sessions.rawFile} END`,
    ))),
    inArray(sessions.gameId, reprocessableGameIds),
    isNotNull(sessions.rawFile),
    or(isNull(sessions.source), ne(sessions.source, "cloud-import")),
    or(eq(sessions.captureFormatVersion, 1), eq(sessions.source, MOTEC_SESSION_SOURCE), eq(sessions.source, "ibt")),
    or(
      isNull(sessions.lapDetectorVersion),
      notInArray(sessions.lapDetectorVersion, ids),
      notExists(db.select({ value: sql`1` }).from(sessionResults).where(and(
        eq(sessionResults.sessionId, sessions.id),
        eq(sessionResults.processorVersion, RACE_RESULT_PROCESSOR_ID),
      ))),
      and(
        inArray(sessions.gameId, COMPOUND_GAMES),
        exists(db.select({ value: sql`1` }).from(laps).where(and(eq(laps.sessionId, sessions.id), isNull(laps.tyreCompound)))),
      ),
    ),
  );
}

/** Stale session rows above the cutoff, id-ordered, optionally paged. The raw file may be missing. */
export async function selectStaleSessionRows(
  currentDetectorIds: string | string[],
  reprocessableGameIds: GameId[],
  page?: { afterId: number; limit: number; throughSessionId?: number },
): Promise<{ id: number; rawFile: string | null; lapDetectorVersion: string | null }[]> {
  const condition = staleSessionCondition(currentDetectorIds, reprocessableGameIds);
  const query = readDb.select({ id: sessions.id, rawFile: sessions.rawFile, lapDetectorVersion: sessions.lapDetectorVersion }).from(sessions)
    .where(and(
      condition,
      page ? gt(sessions.id, page.afterId) : undefined,
      page?.throughSessionId == null ? undefined : lte(sessions.id, page.throughSessionId),
    ))
    .orderBy(sessions.id);
  return page ? query.limit(page.limit).all() : query.all();
}

async function getAvailableStaleSessionRows(
  currentIds: string | string[],
  reprocessableGameIds: GameId[],
): Promise<{ id: number; rawFile: string }[]> {
  const rows = await selectStaleSessionRows(currentIds, reprocessableGameIds);
  return rows.filter(
    (row): row is typeof row & { rawFile: string } =>
      row.rawFile != null && existsSync(row.rawFile),
  );
}

export async function countStaleSessions(
  currentIds: string | string[],
  reprocessableGameIds: GameId[],
): Promise<number> {
  return (await getAvailableStaleSessionRows(currentIds, reprocessableGameIds)).length;
}

/**
 * Get IDs of sessions with stale lap detector versions and available raw files.
 */
export async function getStaleSessions(
  currentIds: string | string[],
  reprocessableGameIds: GameId[],
): Promise<number[]> {
  return (await getAvailableStaleSessionRows(currentIds, reprocessableGameIds)).map((row) => row.id);
}

/**
 * Get sessions with uncompressed raw files (.bin) older than the given age in ms.
 */

export async function getUncompressedSessions(olderThanMs: number): Promise<{ id: number; rawFile: string }[]> {
  const cutoff = new Date(Date.now() - olderThanMs).toISOString();
  const rows = await readDb.select({ id: sessions.id, rawFile: sessions.rawFile })
    .from(sessions)
    .where(
      and(
        sql`${sessions.rawFile} LIKE '%.bin'`,
        sql`datetime(${sessions.createdAt}) < datetime(${cutoff})`,
        notInArray(sessions.rawFile, readDb.select({ sourcePath: sessionCaptureSplitJobs.sourcePath })
          .from(sessionCaptureSplitJobs).where(or(
            eq(sessionCaptureSplitJobs.status, "queued"), eq(sessionCaptureSplitJobs.status, "splitting"),
            eq(sessionCaptureSplitJobs.status, "verifying"), eq(sessionCaptureSplitJobs.status, "publishing"),
          ))),
      )
    )
    .all();
  return rows.filter((r): r is { id: number; rawFile: string } => r.rawFile !== null);
}

/** Sessions stored as a published standalone bundle: one manifest beside its per-lap files. */
export async function getStandaloneCaptureBundles(): Promise<{ id: number; gameId: string; manifestPath: string }[]> {
  const rows = await readDb.select({ id: sessions.id, gameId: sessions.gameId, manifestPath: sessions.captureManifestFile })
    .from(sessions)
    .where(and(
      eq(sessions.captureLayoutVersion, 1),
      eq(sessions.rawFile, sessions.captureManifestFile),
      sql`${sessions.captureManifestFile} LIKE '%capture-manifest.json'`,
    ))
    .all();
  return rows.filter((row): row is typeof row & { manifestPath: string } => row.manifestPath !== null);
}
/** Mark only freshly-created sparse recordings current. */
export async function markSessionCaptureFormatCurrent(sessionId: number): Promise<void> {
  await withDatabaseWrite(() => db.update(sessions).set({ captureFormatVersion: 1 }).where(eq(sessions.id, sessionId)).run());
}
export function isOwnedSessionRawFile(rawFile: string): boolean {
  const sessionsDir = resolveRecordingDirectory();
  const relativePath = relative(sessionsDir, resolve(rawFile));
  return relativePath.length > 0 && !isAbsolute(relativePath) && relativePath !== ".." && !relativePath.startsWith(`..${sep}`);
}

export class SessionCaptureActiveError extends Error {
  constructor() {
    super("Cannot delete session while capture storage is active, recovering, or retains a committed prefix");
    this.name = "SessionCaptureActiveError";
  }
}

async function unlinkOwnedSessionRawFile(rawFile: string | null): Promise<void> {
  if (!rawFile || !isOwnedSessionRawFile(rawFile)) return;
  const stillReferenced = await readDb.select({ id: sessions.id }).from(sessions).where(eq(sessions.rawFile, rawFile)).limit(1).get();
  const jobReference = await readDb.select({ sessionId: sessionCaptureSplitJobs.sessionId })
    .from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sourcePath, rawFile)).limit(1).get();
  const liveReference = await readDb.select({ sessionId: liveCaptures.sessionId }).from(liveCaptures)
    .where(eq(liveCaptures.sourcePath, rawFile)).limit(1).get();
  if (stillReferenced || jobReference || liveReference) return;
  try {
    if (existsSync(rawFile)) unlinkSync(rawFile);
    removeCaptureFailure(rawFile);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
async function unlinkCloudSetupIfUnshared(setupPath: string | null): Promise<void> {
  if (!setupPath || !isOwnedSessionRawFile(setupPath) || !/^cloud-[0-9a-f-]{36}\.setup$/.test(setupPath.split(/[\\/]/).at(-1) ?? "")) return;
  const referenced = await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.cloudImportSetupPath, setupPath)).limit(1).get();
  if (referenced) return;
  try { if (existsSync(setupPath)) unlinkSync(setupPath); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
}

function manifestMemberPaths(manifestPath: string): string[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (!parsed || typeof parsed !== "object" || !("version" in parsed)) return [];
    if (parsed.version === 4) {
      return "archiveFile" in parsed && parsed.archiveFile === "capture.bin.gz"
        ? [resolve(dirname(manifestPath), parsed.archiveFile)] : [];
    }
    if (parsed.version !== 3 || !("chunks" in parsed) || !Array.isArray(parsed.chunks)) return [];
    return parsed.chunks.flatMap((chunk) => {
      if (!chunk || typeof chunk !== "object" || !("path" in chunk) || typeof chunk.path !== "string" || isAbsolute(chunk.path)) return [];
      const path = resolve(dirname(manifestPath), chunk.path);
      const rel = relative(dirname(manifestPath), path);
      return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? [] : [path];
    });
  } catch {
    return [];
  }
}

async function unlinkUnsharedCaptureBundle(manifestFile: string | null, archiveFile: string | null): Promise<void> {
  if (!manifestFile || !isOwnedSessionRawFile(manifestFile)) return;
  const candidates = new Set([resolve(manifestFile), ...manifestMemberPaths(resolve(manifestFile)), ...(archiveFile ? [resolve(archiveFile)] : [])]);
  const remaining = await readDb.select({ manifestFile: sessions.captureManifestFile, archiveFile: sessions.captureArchiveFile }).from(sessions).all();
  const referenced = new Set<string>();
  for (const row of remaining) {
    if (row.archiveFile) referenced.add(resolve(row.archiveFile));
    if (!row.manifestFile) continue;
    const manifestPath = resolve(row.manifestFile);
    referenced.add(manifestPath);
    for (const path of manifestMemberPaths(manifestPath)) referenced.add(path);
  }
  const liveRefs = await readDb.select({ archivePath: liveCaptures.archivePath, sourcePath: liveCaptures.sourcePath }).from(liveCaptures).all();
  for (const row of liveRefs) {
    referenced.add(resolve(row.archivePath));
    referenced.add(resolve(row.sourcePath));
  }
  for (const path of candidates) {
    clearCaptureManifestCache(path);
    if (referenced.has(path) || !isOwnedSessionRawFile(path)) continue;
    try {
      if (existsSync(path)) unlinkSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export async function revokeUnreferencedLmuOpponentIndexes(sourcePaths: readonly (string | null)[]): Promise<void> {
  const candidates = new Map<string, string>();
  for (const sourcePath of sourcePaths) {
    if (sourcePath) {
      const canonicalPath = await canonicalLmuOpponentSourcePath(sourcePath);
      candidates.set(canonicalPath, canonicalPath);
    }
  }
  if (candidates.size === 0) return;
  const [sessionReferences, jobReferences, liveReferences] = await Promise.all([
    readDb.select({
      rawFile: sessions.rawFile,
      captureManifestFile: sessions.captureManifestFile,
      captureArchiveFile: sessions.captureArchiveFile,
    }).from(sessions).all(),
    readDb.select({ sourcePath: sessionCaptureSplitJobs.sourcePath })
      .from(sessionCaptureSplitJobs).all(),
    readDb.select({
      sourcePath: liveCaptures.sourcePath,
      archivePath: liveCaptures.archivePath,
      status: liveCaptures.status,
      committedArchiveLength: liveCaptures.committedArchiveLength,
    }).from(liveCaptures).all(),
  ]);
  const activeLiveReferences = liveReferences
    .filter((row) => ["recording", "finalizing", "recovering"].includes(row.status) ||
      (row.status === "failed" && row.committedArchiveLength > 0))
    .flatMap((row) => [row.sourcePath, row.archivePath]);
  const referencedPaths = [
    ...sessionReferences.flatMap((row) => [row.rawFile, row.captureManifestFile, row.captureArchiveFile]),
    ...jobReferences.map(({ sourcePath }) => sourcePath),
    ...activeLiveReferences,
  ].filter((path): path is string => path != null);
  const canonicalReferences = new Set(await Promise.all(
    referencedPaths.map((path) => canonicalLmuOpponentSourcePath(path)),
  ));
  for (const [key, sourcePath] of candidates) {
    if (!canonicalReferences.has(key)) await revokeLmuOpponentIndex(sourcePath);
  }
}

/**
 * Delete a session and its laps. Refuse deletion while a split attempt owns its source.
 */
async function deleteSessionUnlocked(sessionId: number): Promise<{ lapCount: number; indexSourcePath: string | null } | null> {
  const racingLines = await getRacingLineKeysForSession(sessionId);
  const deleted = await withDatabaseWrite(() => db.transaction(async (tx) => {
    const session = await tx.select({
      rawFile: sessions.rawFile,
      manifestFile: sessions.captureManifestFile,
      archiveFile: sessions.captureArchiveFile,
      setupPath: sessions.cloudImportSetupPath,
      gameId: sessions.gameId,
    }).from(sessions).where(eq(sessions.id, sessionId)).get();
    if (!session) return null;
    const liveCapture = await tx.select({ status: liveCaptures.status, committedArchiveLength: liveCaptures.committedArchiveLength })
      .from(liveCaptures).where(eq(liveCaptures.sessionId, sessionId)).get();
    if (liveCapture && (["recording", "finalizing", "recovering"].includes(liveCapture.status) ||
        (liveCapture.status === "failed" && liveCapture.committedArchiveLength > 0))) throw new SessionCaptureActiveError();
    const activeJob = await tx.select({ sessionId: sessionCaptureSplitJobs.sessionId })
      .from(sessionCaptureSplitJobs).where(and(
        eq(sessionCaptureSplitJobs.sessionId, sessionId),
        inArray(sessionCaptureSplitJobs.status, ["splitting", "verifying", "publishing"]),
      )).get();
    if (activeJob) throw new SessionCaptureActiveError();
    await tx.delete(sessionCaptureSplitJobs).where(and(
      eq(sessionCaptureSplitJobs.sessionId, sessionId),
      eq(sessionCaptureSplitJobs.status, "queued"),
    )).run();
    const lapRows = await tx.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, sessionId)).all();
    const scopes = await tx.selectDistinct({ gameId: sessions.gameId, driverKey: strategyStints.driverKey })
      .from(strategyStints).innerJoin(sessions, eq(sessions.id, strategyStints.sessionId)).where(eq(sessions.id, sessionId)).all();
    await tx.delete(sessions).where(eq(sessions.id, sessionId)).run();
    const changes = await readStrategyHistoryChanges(tx, scopes);
    return { ...session, lapIds: lapRows.map(({ id }) => id), changes };
  }), undefined, "session.delete");
  if (!deleted) return null;
  if (deleted.changes.length) raceStrategyRuntime().publishHistory(deleted.changes);
  const deletedSourcePath = deleted.manifestFile ?? deleted.rawFile;
  const indexSourcePath = deleted.gameId === "lmu" && deletedSourcePath
    ? await canonicalLmuOpponentSourcePath(deletedSourcePath)
    : null;
  for (const lapId of deleted.lapIds) cacheDelete(lapId);
  for (const filePath of await deleteOrphanedRacingLines(racingLines)) await removeRacingLineSvg(filePath);
  await unlinkOwnedSessionRawFile(deleted.rawFile);
  await unlinkUnsharedCaptureBundle(deleted.manifestFile, deleted.archiveFile);
  await unlinkCloudSetupIfUnshared(deleted.setupPath);
  return { lapCount: deleted.lapIds.length, indexSourcePath };
}
export async function deleteSessionForImportRollback(
  sessionId: number,
): Promise<{ lapCount: number; indexSourcePath: string | null }> {
  const deleted = await withSessionCaptureMaintenanceLock(() => deleteSessionUnlocked(sessionId));
  return deleted ?? { lapCount: 0, indexSourcePath: null };
}

export async function deleteSession(sessionId: number): Promise<number> {
  const deleted = await deleteSessionForImportRollback(sessionId);
  if (deleted.indexSourcePath) await revokeUnreferencedLmuOpponentIndexes([deleted.indexSourcePath]);
  return deleted.lapCount;
}

export async function getSessionIdHighWater(): Promise<number> {
  const row = await readDb.select({ id: sql<number>`coalesce(max(${sessions.id}), 0)` }).from(sessions).get();
  return row?.id ?? 0;
}

export async function deleteEmptySessions(options: { activeSessionId?: number; throughSessionId?: number } = {}): Promise<number> {
  const outcome = await withSessionCaptureMaintenanceLock(async () => {
    const empties = await readDb.select({ id: sessions.id, rawFile: sessions.rawFile })
      .from(sessions)
      .leftJoin(laps, eq(laps.sessionId, sessions.id))
      .where(and(
        sql`${sessions.lapDetectorVersion} IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM ${strategyStints} WHERE ${strategyStints.sessionId}=${sessions.id} AND ${strategyStints.status}='active')
          AND NOT EXISTS (SELECT 1 FROM ${pitEstimates} WHERE ${pitEstimates.sessionId}=${sessions.id})`,
        options.throughSessionId == null ? undefined : lte(sessions.id, options.throughSessionId),
      ))
      .groupBy(sessions.id)
      .having(sql`count(${laps.id}) = 0`)
      .all();
    const candidateIds = empties.filter(({ id, rawFile }) => id !== options.activeSessionId && !(rawFile && hasCaptureFailure(rawFile))).map(({ id }) => id);
    if (candidateIds.length === 0) return { deleted: 0, indexSourcePaths: [] as string[] };
    const activeJobs = await readDb.select({ sessionId: sessionCaptureSplitJobs.sessionId })
      .from(sessionCaptureSplitJobs)
      .where(and(
        inArray(sessionCaptureSplitJobs.sessionId, candidateIds),
        inArray(sessionCaptureSplitJobs.status, ["queued", "splitting", "verifying", "publishing"]),
      )).all();
    const protectedIds = new Set(activeJobs.map(({ sessionId }) => sessionId));
    let deletedCount = 0;
    const indexSourcePaths: string[] = [];
    for (const id of candidateIds) {
      if (protectedIds.has(id)) continue;
      try {
        const deleted = await deleteSessionUnlocked(id);
        if (deleted) {
          deletedCount++;
          if (deleted.indexSourcePath) indexSourcePaths.push(deleted.indexSourcePath);
        }
      } catch (error) {
        if (!(error instanceof SessionCaptureActiveError)) throw error;
      }
    }
    return { deleted: deletedCount, indexSourcePaths };
  });
  await revokeUnreferencedLmuOpponentIndexes(outcome.indexSourcePaths);
  return outcome.deleted;
}


/** Get all lap metadata needed to preserve rows during reprocessing. */


type SessionProcessingSource = {
  id: number;
  gameId: string;
  rawFile: string | null;
  captureManifestFile: string | null;
  capturePhase?: SessionCaptureSplitPhase | null;
};

const READY_PROCESSING: ProcessingMetadata = { state: "ready", stage: null, error: null };

async function projectSessionProcessingMetadata(
  rows: readonly SessionProcessingSource[],
  capturePhases?: ReadonlyMap<number, SessionCaptureSplitPhase>,
): Promise<Map<number, ProcessingMetadata>> {
  const sourcePaths: string[] = [];
  for (const row of rows) {
    if (row.gameId !== "lmu") continue;
    const sourcePath = row.captureManifestFile ?? row.rawFile;
    if (sourcePath) sourcePaths.push(sourcePath);
  }
  const indexProcessing = await getLmuOpponentProcessingBySource(sourcePaths);
  return new Map(rows.map((row) => {
    const sourcePath = row.gameId === "lmu" ? row.captureManifestFile ?? row.rawFile : null;
    const indexState = sourcePath ? indexProcessing.get(resolve(sourcePath)) : undefined;
    return [row.id, mergeLapProcessingMetadata(
      capturePhases?.get(row.id) ?? row.capturePhase,
      indexState ?? READY_PROCESSING,
    )];
  }));
}

export async function getSessionProcessingById(id: number, gameId: GameId): Promise<ProcessingMetadata | null> {
  const row = await readDb.select({
    id: sessions.id,
    gameId: sessions.gameId,
    rawFile: sessions.rawFile,
    captureManifestFile: sessions.captureManifestFile,
    capturePhase: sessionCaptureSplitJobs.status,
  })
    .from(sessions)
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .where(eq(sessions.id, id))
    .get();
  if (!row || row.gameId !== gameId) return null;
  return (await projectSessionProcessingMetadata([row])).get(id) ?? READY_PROCESSING;
}

/**
 * Get all sessions with lap counts, newest first.
 */

export async function getSessions(gameId?: GameId): Promise<SessionMeta[]> {
  const query = readDb.select({
    id: sessions.id,
    carId: sessions.carId,
    trackId: sessions.trackId,
    createdAt: sessions.createdAt,
    gameId: sessions.gameId,
    rawFile: sessions.rawFile,
    captureManifestFile: sessions.captureManifestFile,
    ownership: sessions.ownership,
    isFavorite: sessions.isFavorite,
    telemetryAvailable: sql<number>`${sessions.rawFile} IS NOT NULL OR ${sessions.captureManifestFile} IS NOT NULL`,
    notes: sessions.notes,
    source: sessions.source,
    sessionType: sessions.sessionType,
    sourceEventId: sessions.sourceEventId,
    eventBoundary: sessions.eventBoundary,
    catalogVersion: sessions.catalogVersion,
    catalogHash: sessions.catalogHash,
    catalogSchemaVersion: sessions.catalogSchemaVersion,
    parserVersion: sessions.parserVersion,
    resolverVersion: sessions.resolverVersion,
    derivationVersion: sessions.derivationVersion,
  })
    .from(sessions)
    .orderBy(desc(sessions.id));

  const rows = gameId
    ? await query.where(eq(sessions.gameId, gameId)).all()
    : await query.all();
  const splitJobRows = rows.length
    ? await readDb.select({
      sessionId: sessionCaptureSplitJobs.sessionId,
      jobId: sessionCaptureSplitJobs.jobId,
      attemptId: sessionCaptureSplitJobs.attemptId,
      sequence: sessionCaptureSplitJobs.sequence,
      phase: sessionCaptureSplitJobs.status,
      processedSourceFrames: sessionCaptureSplitJobs.processedSourceFrames,
      totalSourceFrames: sessionCaptureSplitJobs.totalSourceFrames,
      completedLapArtifacts: sessionCaptureSplitJobs.completedLapArtifacts,
      totalLapArtifacts: sessionCaptureSplitJobs.totalLapArtifacts,
      errorCode: sessionCaptureSplitJobs.errorCode,
    }).from(sessionCaptureSplitJobs).where(inArray(sessionCaptureSplitJobs.sessionId, rows.map(({ id }) => id))).all()
    : [];
  const splitJobs = new Map(splitJobRows.map((job) => [job.sessionId, job]));
  const processingBySession = await projectSessionProcessingMetadata(
    rows,
    new Map(splitJobRows.map((job) => [job.sessionId, job.phase])),
  );

  const elapsedRows = rows.length
    ? await readDb.select({
      sessionId: dashboardSessionSummaries.sessionId,
      elapsedSeconds: dashboardSessionSummaries.elapsedSeconds,
    })
      .from(dashboardSessionSummaries)
      .innerJoin(dashboardSummaryState, eq(dashboardSummaryState.sessionId, dashboardSessionSummaries.sessionId))
      .where(and(
        inArray(dashboardSessionSummaries.sessionId, rows.map(({ id }) => id)),
        eq(dashboardSummaryState.metadataDirty, 0),
        eq(dashboardSummaryState.captureDirty, 0),
        eq(dashboardSummaryState.deleted, 0),
        eq(dashboardSummaryState.processorVersion, DASHBOARD_PROCESSOR_VERSION),
        eq(dashboardSessionSummaries.processorVersion, DASHBOARD_PROCESSOR_VERSION),
        eq(dashboardSummaryState.publishedRevision, dashboardSummaryState.sourceRevision),
        eq(dashboardSessionSummaries.sourceRevision, dashboardSummaryState.sourceRevision),
        eq(dashboardSessionSummaries.durationStatus, "available"),
      ))
      .all()
    : [];
  const elapsedBySession = new Map(elapsedRows.map(({ sessionId, elapsedSeconds }) => [sessionId, elapsedSeconds]));
  const sessionIds = rows.map(({ id }) => id);
  const lapSummaries = new Map<number, { count: number; best: number }>();
  const lapRows = await readDb
    .select({ sessionId: laps.sessionId, lapTime: laps.lapTime, isValid: laps.isValid, classification: laps.classification })
    .from(laps)
    .where(inArray(laps.sessionId, sessionIds))
    .all();
  for (const lap of lapRows) {
    const summary = lapSummaries.get(lap.sessionId) ?? { count: 0, best: Number.POSITIVE_INFINITY };
    summary.count++;
    if (lap.isValid && isPaceLap(lap.classification)) summary.best = Math.min(summary.best, lap.lapTime);
    lapSummaries.set(lap.sessionId, summary);
  }
  const resultRows = await readDb.select({
    id: sessionResults.id,
    sessionId: sessionResults.sessionId,
    classification: sessionResults.classification,
    finishingPosition: sessionResults.finishingPosition,
    qualifyingPosition: sessionResults.qualifyingPosition,
    outcomeStatus: sessionResults.outcomeStatus,
    isPodium: sessionResults.isPodium,
    isFastestLap: sessionResults.isFastestLap,
    pitCount: sessionResults.pitCount,
  })
    .from(sessionResults)
    .where(inArray(sessionResults.sessionId, sessionIds))
    .orderBy(desc(sessionResults.id))
    .all();
  const resultBySession = new Map(resultRows.map((row) => [row.sessionId, row]));
  const pitDurationRows = await readDb
    .select({ resultId: pitEvents.resultId, duration: sql<number | null>`sum(${pitEvents.durationSeconds})` })
    .from(pitEvents)
    .where(inArray(pitEvents.resultId, resultRows.map(({ id }) => id)))
    .groupBy(pitEvents.resultId)
    .all();
  const pitDurationByResult = new Map(pitDurationRows.map(({ resultId, duration }) => [resultId, duration]));
  const result: SessionMeta[] = [];
  for (const session of rows) {
    const lapSummary = lapSummaries.get(session.id);

    const { rawFile: _rawFile, captureManifestFile: _captureManifestFile, ...sessionMetadata } = session;
    const splitJob = splitJobs.get(session.id);
    const normalizedSession = {
      processing: processingBySession.get(session.id) ?? READY_PROCESSING,
      ...sessionMetadata,
      sessionType: session.sessionType ?? undefined,
      ...(session.gameId === "ac-evo" && AC_EVO_FREE_ROAM_MAPS.some((map) => map.id === session.trackId) ? { freeRoam: true } : {}),
      telemetryAvailable: Boolean(session.telemetryAvailable),
      isFavorite: Boolean(session.isFavorite),
      captureSplit: splitJob
        ? {
          sessionId: splitJob.sessionId,
          jobId: splitJob.jobId,
          attemptId: splitJob.attemptId,
          sequence: splitJob.sequence,
          phase: splitJob.phase,
          ...(splitJob.processedSourceFrames == null ? {} : { processedSourceFrames: splitJob.processedSourceFrames }),
          ...(splitJob.totalSourceFrames == null ? {} : { totalSourceFrames: splitJob.totalSourceFrames }),
          completedLapArtifacts: splitJob.completedLapArtifacts,
          totalLapArtifacts: splitJob.totalLapArtifacts,
          ...(splitJob.errorCode == null ? {} : { errorCode: splitJob.errorCode as SessionCaptureSplitErrorCode }),
        }
        : undefined,
    };
    const resultRow = resultBySession.get(session.id);
    result.push({
      ...normalizedSession,
      elapsedSeconds: elapsedBySession.get(session.id) ?? null,
      lapCount: lapSummary?.count ?? 0,
      bestLapTime: lapSummary && Number.isFinite(lapSummary.best) ? lapSummary.best : 0,
      resultClassification: resultRow?.classification ?? null,
      finishingPosition: resultRow?.finishingPosition ?? null,
      qualifyingPosition: resultRow?.qualifyingPosition ?? null,
      resultOutcomeStatus: resultRow?.outcomeStatus ?? null,
      isPodium: resultRow?.isPodium ?? null,
      isFastestLap: resultRow?.isFastestLap ?? null,
      pitCount: resultRow?.pitCount ?? null,
      pitDurationSeconds: resultRow ? pitDurationByResult.get(resultRow.id) ?? null : null,
      notes: session.notes ?? undefined,
      source: session.source ?? undefined,
      gameId: session.gameId as GameId,
      catalogVersion: session.catalogVersion ?? undefined,
      catalogHash: session.catalogHash ?? undefined,
      catalogSchemaVersion: session.catalogSchemaVersion ?? undefined,
      parserVersion: session.parserVersion ?? undefined,
      resolverVersion: session.resolverVersion ?? undefined,
      derivationVersion: session.derivationVersion ?? undefined,
      ownership: session.ownership === "others" ? "others" : "mine",
    });
  }
  return result;
}

const currentSummaryFilters = [
  eq(dashboardSessionSummaries.evidenceVersion, DASHBOARD_PROCESSOR_VERSION),
  eq(dashboardSummaryState.captureDirty, 0),
  eq(dashboardSummaryState.deleted, 0),
  eq(dashboardSummaryState.sourceRevision, dashboardSummaryState.publishedRevision),
  eq(dashboardSummaryState.processorVersion, DASHBOARD_PROCESSOR_VERSION),
];

/** RaceRoom sector lines differ between layouts, so only sessions with the same native layout are compared. */
async function bestNativeLayoutSectors(
  session: { id: number; carId: string; trackId: string },
  layoutKey: string,
  sectorCount: number,
): Promise<Array<number | null>> {
  const rows = await readDb.select({ sectorIndex: dashboardSessionSectors.sectorIndex, bestSeconds: dashboardSessionSectors.bestSeconds })
    .from(dashboardSessionSectors)
    .innerJoin(dashboardSessionSummaries, eq(dashboardSessionSummaries.sessionId, dashboardSessionSectors.sessionId))
    .innerJoin(dashboardSummaryState, eq(dashboardSummaryState.sessionId, dashboardSessionSectors.sessionId))
    .innerJoin(sessions, eq(sessions.id, dashboardSessionSectors.sessionId))
    .where(and(
      eq(sessions.gameId, "raceroom"), eq(sessions.ownership, "mine"),
      eq(sessions.carId, session.carId), eq(sessions.trackId, session.trackId),
      sql`${sessions.id} != ${session.id}`,
      eq(dashboardSessionSectors.layoutKey, layoutKey),
      eq(dashboardSessionSummaries.sectorLayoutKey, layoutKey),
      ...currentSummaryFilters,
    )).all();
  const best = new Array<number | null>(sectorCount).fill(null);
  for (const { sectorIndex, bestSeconds } of rows) {
    if (sectorIndex < 0 || sectorIndex >= sectorCount || bestSeconds <= 0) continue;
    const prior = best[sectorIndex];
    if (prior == null || bestSeconds < prior) best[sectorIndex] = bestSeconds;
  }
  return best;
}

/**
 * Fetch-only data needed for a session recap: the session row, its laps, the
 * track's length (metres, null when no outline), and the best valid lap time
 * for the same track + car + game from every OTHER session. No math here —
 * see packages/backend-core/lap-analysis/recap.ts::computeRecap for the rules.
 *
 * Returns null when the session doesn't exist or its gameId doesn't match.
 */

async function raceRoomRecapSummary(sessionId: number) {
  return await readDb.select({
    trackLengthMeters: dashboardSessionSummaries.trackLengthMeters,
    sectorLayoutKey: dashboardSessionSummaries.sectorLayoutKey,
    sectorCount: dashboardSessionSummaries.sectorCount,
  }).from(dashboardSessionSummaries)
    .innerJoin(dashboardSummaryState, eq(dashboardSummaryState.sessionId, dashboardSessionSummaries.sessionId))
    .where(and(eq(dashboardSessionSummaries.sessionId, sessionId), ...currentSummaryFilters)).get() ?? null;
}

function recapTrackLength(gameId: GameId, trackId: string): number | null {
  if (gameId === "lmu" && trackId) return (getLMUTrack(trackId)?.lengthKm ?? 0) * 1_000 || null;
  return getTrackLengthMeters(gameId, trackId);
}

function bestPositiveSectors(rows: readonly { sectorTimes: number[] | null }[], sectorCount: number): Array<number | null> {
  const best: Array<number | null> = [];
  for (const { sectorTimes } of rows) {
    if (sectorTimes?.length !== sectorCount) continue;
    sectorTimes.forEach((time, index) => {
      if (time > 0 && time < (best[index] ?? Infinity)) best[index] = time;
    });
  }
  return best;
}

export async function getSessionRecapData(
  id: number,
  gameId: GameId,
): Promise<{
  session: RecapSessionInput;
  laps: RecapLapInput[];
  trackLengthM: number | null;
  allTimeBestSec: number | null;
  allTimeBestSectors: Array<number | null> | null;
} | null> {
  const sessionRow = await readDb.select({
    id: sessions.id,
    carId: sessions.carId,
    trackId: sessions.trackId,
    gameId: sessions.gameId,
    createdAt: sessions.createdAt,
    ownership: sessions.ownership,
  })
    .from(sessions)
    .where(eq(sessions.id, id))
    .get();

  if (!sessionRow || sessionRow.gameId !== gameId) return null;

  const lapRows = await readDb
    .select({
      id: laps.id,
      lapNumber: laps.lapNumber,
      lapTime: laps.lapTime,
      isValid: laps.isValid,
      classification: laps.classification,
      sectorTimes: laps.sectorTimes,
      invalidReason: laps.invalidReason,
    })
    .from(laps)
    .where(eq(laps.sessionId, id))
    .orderBy(laps.lapNumber)
    .all();

  const nativeSummary = gameId === "raceroom" && sessionRow.ownership === "mine" ? await raceRoomRecapSummary(id) : null;
  const trackLengthM = nativeSummary?.trackLengthMeters ?? recapTrackLength(gameId, sessionRow.trackId);
  const sessionSectorCount = recapSectorCount(lapRows);
  const otherSessionPaceLapFilters = [
    eq(sessions.trackId, sessionRow.trackId),
    eq(sessions.carId, sessionRow.carId),
    eq(sessions.gameId, gameId),
    sql`${sessions.id} != ${id}`,
    eq(laps.isValid, true),
    paceLapCondition(),
    sql`${laps.lapTime} > 0`,
  ];

  const bestOtherRow = await readDb.select({ lapTime: laps.lapTime })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(...otherSessionPaceLapFilters))
    .orderBy(laps.lapTime)
    .limit(1)
    .get();

  let allTimeBestSectors: Array<number | null> = [];
  if (gameId === "raceroom") {
    const layoutKey = nativeSummary?.sectorLayoutKey;
    if (nativeSummary && layoutKey && nativeSummary.sectorCount === sessionSectorCount) {
      allTimeBestSectors = await bestNativeLayoutSectors({ id, carId: sessionRow.carId, trackId: sessionRow.trackId }, layoutKey, sessionSectorCount);
    }
  } else {
    const otherSectorRows = await readDb.select({ sectorTimes: laps.sectorTimes })
      .from(laps)
      .innerJoin(sessions, eq(laps.sessionId, sessions.id))
      .where(
        and(
          ...otherSessionPaceLapFilters,
          sql`${laps.sectorTimes} IS NOT NULL`,
        ),
      )
      .all();
    allTimeBestSectors = bestPositiveSectors(otherSectorRows, sessionSectorCount);
  }

  return {
    session: {
      id: sessionRow.id,
      carId: sessionRow.carId,
      trackId: sessionRow.trackId,
      gameId: sessionRow.gameId as GameId,
      createdAt: sessionRow.createdAt,
      ownership: sessionRow.ownership === "others" ? "others" : "mine",
    },
    laps: lapRows.map((l) => ({ ...l, isValid: Boolean(l.isValid) })),
    trackLengthM,
    allTimeBestSec: bestOtherRow?.lapTime ?? null,
    allTimeBestSectors:
      allTimeBestSectors.length > 0 ? allTimeBestSectors : null,
  };
}

/**
 * Weather and native sector starts already derived from the session's capture.
 * Null when they are not stored yet: the capture is waiting to be processed, or the session is not the driver's own.
 */
export async function getStoredSessionRecapEvidence(id: number): Promise<SessionRecapEvidence | null> {
  const row = await readDb.select({
    weatherConditions: dashboardSessionSummaries.weatherConditionsJson,
    sectorStarts: dashboardSessionSummaries.sourceSectorStartsJson,
  })
    .from(dashboardSessionSummaries)
    .innerJoin(dashboardSummaryState, eq(dashboardSummaryState.sessionId, dashboardSessionSummaries.sessionId))
    .where(and(
      eq(dashboardSessionSummaries.sessionId, id),
      eq(dashboardSessionSummaries.evidenceVersion, DASHBOARD_PROCESSOR_VERSION),
      eq(dashboardSummaryState.captureDirty, 0),
      eq(dashboardSummaryState.deleted, 0),
    ))
    .get();
  if (!row) return null;
  const conditions = row.weatherConditions ? JSON.parse(row.weatherConditions) as TrackConditions : null;
  // Rows written before the sky category was stored lack the key; null means the source reported none.
  if (conditions && conditions.weatherKind === undefined) return null;
  return {
    weather: recapWeather(conditions),
    sectorStarts: row.sectorStarts ? JSON.parse(row.sectorStarts) as number[] : null,
  };
}

function recapSectorCount(lapRows: readonly Pick<RecapLapInput, "isValid" | "sectorTimes">[]): number {
  return lapRows.find(
    (lap) =>
      Boolean(lap.isValid) &&
      lap.sectorTimes != null &&
      lap.sectorTimes.length >= 2 &&
      lap.sectorTimes.every((time) => time > 0),
  )?.sectorTimes?.length ?? 0;
}

/** Parses lap captures, which can take seconds; keep it off the recap's own request. */
export async function getSessionNativeSectorStarts(gameId: GameId, lapRows: readonly RecapLapInput[]): Promise<number[] | null> {
  const gameAdapter = tryGetGame(gameId);
  const sectorCount = recapSectorCount(lapRows);
  if (!gameAdapter?.nativeSectors || !gameAdapter.getNativeSectorLayout || sectorCount < 2) return null;
  for (const row of lapRows) {
    if (row.sectorTimes?.length !== sectorCount) continue;
    const lap = await getLapById(row.id);
    for (const packet of lap?.telemetry ?? []) {
      const layout = gameAdapter.getNativeSectorLayout(packet);
      if (layout?.starts.length === sectorCount) return [...layout.starts];
    }
  }
  return null;
}
