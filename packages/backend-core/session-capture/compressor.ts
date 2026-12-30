/**
 * Background session compressor.
 *
 * Runs every 5 minutes. While no session is actively recording, compresses
 * captures older than 30 minutes. A single-file .bin becomes .bin.gz with its DB
 * path updated. Files of a capture-manifest.json bundle become zstd under the
 * same .bin names, also those that older versions stored as gzip, and their lap
 * files are written in slices that can be read on their own.
 * Skips if a session is active to avoid competing with live writes.
 */
import { unlinkSync, existsSync } from "node:fs";
import { lstat, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Cause, Effect, Fiber, Schedule } from "effect";
import { readStoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import type { Manifest } from "@raceiq/capture-splitting";
import { getStandaloneCaptureBundles, getUncompressedSessions } from "../db/session-queries";
import { db, flushDatabaseToDisk, readDb } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { isSessionActive } from "../telemetry/live-pipeline";
import { and, eq, inArray, or, gt } from "drizzle-orm";
import { dashboardSummaryState, sessions, sessionCaptureSplitJobs, liveCaptures } from "@raceiq/db/schema";
import { recoverPendingOpponentRemovalCleanup, removeAgedOpponents } from "./opponent-removal";
import { cleanupOrphanSessionFiles, listSessionCaptureFiles, loadReferencedCapturePaths } from "./cleanup";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { repairDirectCaptureManifests } from "./direct-capture-repair";
import { cleanupExpiredStagedMotec } from "../motec/import-staging";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { executeSessionCleanup, SessionCleanupBusyError } from "./session-cleanup";
import { releaseDashboardCaptureCheckpoint, republishPersistedDashboardCaptureFacts } from "./dashboard-processor";
import { hasPendingLayoutMigration } from "./layout-migration-journal";
import {
  getRecordingMaintenanceController,
  admitMaintenance,
  releaseMaintenance,
  trackMaintenanceFiber,
  disposeRecordingMaintenanceRuntime,
  RecordingMaintenanceBusyError,
  RecordingMaintenanceIOError,
  RecordingMaintenanceValidationError,
} from "./maintenance-runtime";
import { cleanupInterruptedSessionDownsampleFiles, runScheduledSessionDownsampleEffect } from "./session-downsample";
import { isRecordingRetentionPolicyValid } from "@raceiq/shared/platform/runtime/recording-frequency";
import { RecordingStorageBusyError, reserveRecordingStorageOperation } from "./storage-activity";
import { fileIdentity, withVerifiedGzip } from "./gzip-swap";
import { loadCaptureManifest } from "./source-loader";
import { findLapsToSlice, sliceLapFile, type LapSlicingOutcome, type LapToSlice } from "./lap-slicer";
import { BUNDLE_TEMP_NAME, isKeptAsIs, UnreadableCaptureError, zstdCaptureFileInPlace } from "./zstd-swap";
import { beginSessionSourceMutation, SessionSourceMutationActiveError } from "./source-mutation-activity";
import { readOnlineRecordingSource, tryBeginOnlineRecordingSourceMutation } from "@raceiq/db/online-recording-source-queries";
import { preserveLmuOpponentIndex, startLmuOpponentIndexRuntime, stopLmuOpponentIndexRuntime } from "./lmu-opponent-index-runtime";

const COMPRESSION_DELAY_MS = 30 * 60 * 1000;
/** Manifest identity of bundles with nothing left to compress, so idle passes do not reopen their files. */
const settledBundles = new Map<string, string>();
/** Manifest identity of bundles whose files are all compressed but may still need slicing or conversion from gzip. */
const compressedBundles = new Map<string, string>();
/** Time one pass may spend on files that are already compressed, because it holds the maintenance lock. */
const RESLICE_BUDGET_MS = 60_000;
type MaintenanceError = RecordingMaintenanceBusyError | RecordingMaintenanceIOError | RecordingMaintenanceValidationError;

function maintenanceIOError(operation: string, cause: unknown): RecordingMaintenanceIOError {
  return new RecordingMaintenanceIOError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });
}

interface CompressedFile {
  gzPath: string;
  sizeSummary: string;
}

async function writeCompressedFile(binPath: string): Promise<CompressedFile> {
  const gzPath = `${binPath}.gz`;
  if (existsSync(gzPath)) {
    throw new Error(`Compressed target already exists: ${gzPath}`);
  }
  const tempPath = `${gzPath}.${crypto.randomUUID()}.tmp`;
  return withVerifiedGzip(binPath, tempPath, async ({ sourceBytes, compressedBytes }) => {
    await rename(tempPath, gzPath);
    return { gzPath, sizeSummary: `${(sourceBytes / 1024).toFixed(0)}KB → ${(compressedBytes / 1024).toFixed(0)}KB` };
  });
}

async function withSourceMutation<T>(sessionIds: readonly number[], operation: () => Promise<T>): Promise<T> {
  const releases: Array<() => void> = [];
  try {
    for (const sessionId of sessionIds) releases.push(beginSessionSourceMutation(sessionId));
    for (const sessionId of sessionIds) {
      if (await tryBeginOnlineRecordingSourceMutation(sessionId)) continue;
      if (await readOnlineRecordingSource(sessionId)) throw new SessionSourceMutationActiveError(sessionId);
    }
    return await operation();
  } finally {
    for (const release of releases.reverse()) release();
  }
}

async function compressSessionGroup(binPath: string): Promise<void> {
  const references = await readDb.select({ id: sessions.id }).from(sessions).where(eq(sessions.rawFile, binPath)).all();
  const ids = references.map(({ id }) => id);
  if (ids.length === 0) return;
  await withSourceMutation(ids, async () => {
    const compressedFile = await writeCompressedFile(binPath);
    try {
      await withDatabaseWrite(() => db.transaction(async (tx) => {
        await tx.update(sessions).set({ rawFile: compressedFile.gzPath }).where(eq(sessions.rawFile, binPath)).run();
        await tx.update(dashboardSummaryState).set({ captureReady: 0 }).where(inArray(dashboardSummaryState.sessionId, ids)).run();
      }));
    } catch (error) {
      await rm(compressedFile.gzPath, { force: true }).catch((cleanupError) => {
        console.error(`[Compressor] Failed to remove uncommitted target ${compressedFile.gzPath}:`, cleanupError);
      });
      throw error;
    }
    const preserved = await republishPersistedDashboardCaptureFacts(ids);
    if (!preserved) {
      for (const sessionId of ids) await releaseDashboardCaptureCheckpoint(sessionId);
    }

    // After a power cut the database could otherwise point to the .bin again.
    if (await flushDatabaseToDisk()) unlinkSync(binPath);
    else console.warn(`[Compressor] ${binPath} stays until the next cleanup, because the database is in use`);
    console.log(`[Compressor] ${ids.length} session(s): ${binPath} → ${compressedFile.gzPath} (${compressedFile.sizeSummary})`);
  });
}

/**
 * Compress a .bin file on disk that has no matching DB session row (orphan).
 * Writes .bin.gz, removes .bin. No DB update since there's nothing to point.
 */
async function compressOrphanFile(binPath: string): Promise<void> {
  const compressedFile = await writeCompressedFile(binPath);
  unlinkSync(binPath);
  console.log(`[Compressor] (orphan) ${binPath} → ${compressedFile.gzPath} (${compressedFile.sizeSummary})`);
}

interface BundleFile {
  path: string;
  byteLength: number;
  encoding: "identity" | "gzip";
}

async function removeLeftoverBundleTemps(directory: string): Promise<void> {
  for (const name of await readdir(directory)) {
    if (BUNDLE_TEMP_NAME.test(name)) await rm(join(directory, name), { force: true });
  }
}

function compressibleBundleMembers(manifest: Manifest): Map<string, number> {
  const members = new Map(manifest.chunks.map((chunk) => [chunk.path, chunk.byteLength]));
  const companion = manifest.opponentCompanion;
  if (companion && manifest.opponentRetention !== "removed" && manifest.opponentRetention !== "not-recorded" &&
      companion.committedPrefix.byteLength === companion.byteLength) {
    members.set(companion.file, companion.byteLength);
  }
  return members;
}

async function describeBundleFile(path: string, byteLength: number): Promise<BundleFile | null> {
  if (!existsSync(path)) return null;
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) return null;
  const encoding = await readStoredEncoding(path);
  if (encoding !== "gzip" && (encoding !== "identity" || info.size !== byteLength)) return null;
  return await isKeptAsIs(path) ? null : { path, byteLength, encoding };
}

/** Plain and gzipped files of a bundle. */
async function findBundleFilesToConvert(directory: string, manifest: Manifest): Promise<BundleFile[]> {
  const files: BundleFile[] = [];
  for (const [name, byteLength] of compressibleBundleMembers(manifest)) {
    if (basename(name) !== name || !name.endsWith(".bin")) continue;
    const file = await describeBundleFile(join(directory, name), byteLength);
    if (file) files.push(file);
  }
  return files;
}

interface BundleProgress {
  replaced: string[];
  /** Every file is compressed. */
  compressed: boolean;
  /** No gzipped file is left, and every lap file is sliced or known not to be sliceable. */
  sliced: boolean;
}

function sliceBundleLap(lap: LapToSlice, progress: BundleProgress): Promise<LapSlicingOutcome> {
  return sliceLapFile(lap, () => progress.replaced.push(lap.path));
}

/**
 * Slices the file when it is given as a lap. A lap whose slicing broke is compressed like any other file, and cut again
 * after a restart. One that has to wait for the worker pool is left alone, so that it is only written once.
 */
async function compressBundleFile(file: BundleFile, lap: LapToSlice | undefined, progress: BundleProgress): Promise<LapSlicingOutcome> {
  try {
    const outcome = lap ? await sliceBundleLap(lap, progress) : "failed";
    if (outcome !== "failed") return outcome;
    const result = await zstdCaptureFileInPlace(file.path, file.byteLength, isSessionActive);
    if (result === "cancelled") return "recording";
    if (result === "replaced") progress.replaced.push(file.path);
  } catch (err) {
    if (!(err instanceof UnreadableCaptureError)) progress.compressed = false;
    console.error(`[Compressor] Failed to compress capture file ${file.path}:`, err);
  }
  return "done";
}

async function convertGzippedFiles(files: readonly BundleFile[], laps: ReadonlyMap<string, LapToSlice>, deadline: number, progress: BundleProgress): Promise<void> {
  for (const file of files) {
    const waits = isSessionActive() || Date.now() >= deadline;
    const outcome = waits ? "recording" : await compressBundleFile(file, laps.get(file.path), progress);
    if (outcome !== "done") {
      progress.sliced = false;
      return;
    }
  }
}

async function sliceCompressedLaps(laps: Iterable<LapToSlice>, deadline: number, progress: BundleProgress): Promise<void> {
  for (const lap of laps) {
    if (isSessionActive() || Date.now() >= deadline) {
      progress.sliced = false;
      return;
    }
    try {
      const outcome = await sliceBundleLap(lap, progress);
      if (outcome === "recording" || outcome === "unavailable") {
        progress.sliced = false;
        return;
      }
    } catch (err) {
      progress.sliced = false;
      console.error(`[Compressor] Failed to slice capture file ${lap.path}:`, err);
    }
  }
}

async function compressBundleFiles(files: BundleFile[], lapsToSlice: readonly LapToSlice[], resliceDeadline: number): Promise<BundleProgress> {
  const progress: BundleProgress = { replaced: [], compressed: true, sliced: true };
  const laps = new Map(lapsToSlice.map((lap) => [lap.path, lap]));
  for (const file of files.filter(({ encoding }) => encoding === "identity")) {
    if (isSessionActive()) return { ...progress, compressed: false };
    const outcome = await compressBundleFile(file, laps.get(file.path), progress);
    if (outcome === "recording") return { ...progress, compressed: false };
    if (outcome === "unavailable") progress.compressed = false;
  }
  await convertGzippedFiles(files.filter(({ encoding }) => encoding === "gzip"), laps, resliceDeadline, progress);
  for (const { path } of files) laps.delete(path);
  await sliceCompressedLaps(laps.values(), resliceDeadline, progress);
  return progress;
}

async function isBundleIdle(manifestPath: string, sessionIds: number[], ageMs: number): Promise<boolean> {
  // Sessions record their start time; the manifest is last written when the recording is sealed.
  if (ageMs > 0 && Date.now() - (await stat(manifestPath)).mtimeMs < ageMs) return false;
  return !await hasActiveCaptureWork(manifestPath, sessionIds);
}

async function compressBundle(manifestPath: string, gameId: string, sessionIds: number[], ageMs: number, resliceDeadline: number): Promise<void> {
  if (!existsSync(manifestPath)) return;
  const identity = await fileIdentity(manifestPath);
  if (settledBundles.get(manifestPath) === identity) return;
  if (compressedBundles.get(manifestPath) === identity && Date.now() >= resliceDeadline) return;
  if (!await isBundleIdle(manifestPath, sessionIds, ageMs)) return;
  const manifest = await loadCaptureManifest(manifestPath);
  if (manifest.version !== 3) return;
  const directory = await realpath(dirname(manifestPath));
  await removeLeftoverBundleTemps(directory);
  const files = await findBundleFilesToConvert(directory, manifest);
  const lapsToSlice = await findLapsToSlice(directory, manifest);
  let progress: BundleProgress = { replaced: [], compressed: true, sliced: true };
  const compressFiles = async (): Promise<string[]> => {
    progress = await compressBundleFiles(files, lapsToSlice, resliceDeadline);
    return progress.replaced;
  };
  if (files.length > 0 || lapsToSlice.length > 0) {
    const finished = await withSourceMutation(sessionIds, async () => {
      if (gameId === "lmu") return preserveLmuOpponentIndex(manifestPath, compressFiles);
      await compressFiles();
      return true;
    });
    if (!finished) return;
  }
  if (!progress.compressed) return;
  if (progress.sliced) {
    settledBundles.set(manifestPath, identity);
    compressedBundles.delete(manifestPath);
  } else {
    compressedBundles.set(manifestPath, identity);
  }
}

async function compressBundles(ageMs: number): Promise<void> {
  const bundles = new Map<string, { gameId: string; sessionIds: number[] }>();
  for (const { id, gameId, manifestPath } of await getStandaloneCaptureBundles()) {
    const bundle = bundles.get(manifestPath);
    if (bundle) bundle.sessionIds.push(id);
    else bundles.set(manifestPath, { gameId, sessionIds: [id] });
  }
  for (const known of [settledBundles, compressedBundles]) {
    for (const manifestPath of known.keys()) {
      if (!bundles.has(manifestPath)) known.delete(manifestPath);
    }
  }
  const resliceDeadline = Date.now() + RESLICE_BUDGET_MS;
  for (const [manifestPath, { gameId, sessionIds }] of bundles) {
    if (isSessionActive()) return;
    try {
      await compressBundle(manifestPath, gameId, sessionIds, ageMs, resliceDeadline);
    } catch (err) {
      console.error(`[Compressor] Failed to compress capture bundle ${manifestPath}:`, err);
    }
  }
}

/** Whether a live recording or a split job still owns the capture. */
async function hasActiveCaptureWork(rawFile: string, sessionIds: number[]): Promise<boolean> {
  const activeLiveCapture = await readDb.select({ sessionId: liveCaptures.sessionId })
    .from(liveCaptures)
    .where(and(
      or(
        inArray(liveCaptures.sessionId, sessionIds),
        eq(liveCaptures.sourcePath, rawFile),
        eq(liveCaptures.archivePath, rawFile),
      ),
      or(
        inArray(liveCaptures.status, ["recording", "finalizing", "recovering"]),
        and(eq(liveCaptures.status, "failed"), gt(liveCaptures.committedArchiveLength, 0)),
      ),
    )).limit(1).get();
  if (activeLiveCapture) return true;
  const activeJob = await readDb.select({ sessionId: sessionCaptureSplitJobs.sessionId })
    .from(sessionCaptureSplitJobs)
    .where(and(
      or(
        inArray(sessionCaptureSplitJobs.sessionId, sessionIds),
        eq(sessionCaptureSplitJobs.sourcePath, rawFile),
        eq(sessionCaptureSplitJobs.stagingPath, rawFile),
      ),
      inArray(sessionCaptureSplitJobs.status, ["queued", "splitting", "verifying", "publishing"]),
    )).limit(1).get();
  return activeJob !== undefined;
}

async function runManualCompression(userTriggered: boolean): Promise<void> {
  const runtime = getRecordingMaintenanceController();
  if (!await runtime.managed.runPromise(admitMaintenance(runtime, "maintenance"))) {
    throw new RecordingMaintenanceBusyError({ code: "MOVE_ACTIVE", message: "Recording storage operation is active" });
  }
  let releaseStorage: () => void;
  try {
    releaseStorage = reserveRecordingStorageOperation("downsample");
  } catch (error) {
    await runtime.managed.runPromise(releaseMaintenance(runtime));
    if (error instanceof RecordingStorageBusyError) {
      throw new RecordingMaintenanceBusyError({ code: error.code, message: error.message });
    }
    throw error;
  }
  const operation = Effect.tryPromise({
    try: () => runCompression(userTriggered),
    catch: (cause) => maintenanceIOError("compression", cause),
  }).pipe(
    Effect.uninterruptible,
    Effect.ensuring(Effect.sync(releaseStorage)),
    Effect.ensuring(releaseMaintenance(runtime)),
  );
  const fiber = trackMaintenanceFiber(runtime, runtime.managed.runFork(operation));
  await runtime.managed.runPromise(Fiber.join(fiber));
}

/** Background-style compression: respects the 30-minute age filter. */
export async function runCompressionNow(): Promise<void> {
  await runManualCompression(false);
}

/** User-triggered compression: ignores the age filter, compresses all uncompressed sessions. */
export async function runUserCompressionNow(): Promise<void> {
  await runManualCompression(true);
}

async function runCompression(userTriggered = false): Promise<void> {
  await withSessionCaptureMaintenanceLock(async () => {
    // Recording may have started while this pass waited for maintenance.
    if (isSessionActive()) return;
    if (await hasPendingLayoutMigration()) return;

    const ageMs = userTriggered ? 0 : COMPRESSION_DELAY_MS;
    await compressSingleFileCaptures(userTriggered, ageMs);
    await compressBundles(ageMs);
  });
}

async function findCompressibleCaptures(
  candidates: Awaited<ReturnType<typeof getUncompressedSessions>>,
): Promise<Set<string>> {
  const captures = new Set<string>();
  for (const { rawFile } of candidates) {
    // A session's ordinary raw-file reference is expected; only protect
    // paths owned by live epochs or pending split work. The shared path set
    // also includes every sessions.raw_file, so consulting it here would
    // make every DB-backed capture ineligible for compression.
    const rows = await readDb.select({ id: sessions.id, captureLayoutVersion: sessions.captureLayoutVersion, captureArchiveFile: sessions.captureArchiveFile })
      .from(sessions).where(eq(sessions.rawFile, rawFile)).all();
    if (rows.some((row) => row.captureLayoutVersion != null || row.captureArchiveFile != null)) continue;
    if (await hasActiveCaptureWork(rawFile, rows.map((row) => row.id))) continue;
    captures.add(rawFile);
  }
  return captures;
}

async function findOrphanCaptures(
  userTriggered: boolean,
  dbPaths: ReadonlySet<string>,
  protectedPaths: Awaited<ReturnType<typeof loadReferencedCapturePaths>>,
): Promise<string[]> {
  // User-triggered: also sweep .bin files that live on disk without a DB row.
  // Background (age-gated) runs stay DB-driven so we don't compress brand-new
  // files still being written by a just-finished session.
  if (!userTriggered) return [];
  return (await listSessionCaptureFiles()).filter((path) =>
    path.endsWith(".bin") && !dbPaths.has(path) && !protectedPaths.has(resolve(path)));
}

async function compressSessionGroups(captures: ReadonlySet<string>): Promise<void> {
  for (const rawFile of captures) {
    if (isSessionActive()) break;
    try {
      if (!existsSync(rawFile) || await readStoredEncoding(rawFile) !== "identity") continue;
      await compressSessionGroup(rawFile);
    } catch (err) {
      console.error(`[Compressor] Failed to compress capture ${rawFile}:`, err);
    }
  }
}

async function compressOrphanFiles(orphanPaths: readonly string[]): Promise<void> {
  for (const path of orphanPaths) {
    if (isSessionActive()) break;
    try {
      if (!existsSync(path) || await readStoredEncoding(path) !== "identity") continue;
      await compressOrphanFile(path);
    } catch (err) {
      console.error(`[Compressor] Failed to compress orphan ${path}:`, err);
    }
  }
}

async function compressSingleFileCaptures(userTriggered: boolean, ageMs: number): Promise<void> {
  const protectedPaths = await loadReferencedCapturePaths();
  const candidates = await getUncompressedSessions(ageMs);
  const captures = await findCompressibleCaptures(candidates);

  const orphanPaths = await findOrphanCaptures(userTriggered, captures, protectedPaths);

  const total = captures.size + orphanPaths.length;
  if (total === 0) {
    console.debug("[Compressor] No sessions to compress");
    return;
  }

  console.log(`[Compressor] Compressing ${candidates.length} session(s) across ${captures.size} capture(s), ${orphanPaths.length} orphan file(s)…`);
  await compressSessionGroups(captures);
  await compressOrphanFiles(orphanPaths);
}

let maintenanceFiber: Fiber.Fiber<unknown, unknown> | null = null;

function maintenancePassEffect(): Effect.Effect<void, MaintenanceError> {
  return Effect.gen(function* () {
    yield* Effect.tryPromise({
      try: async () => {
        const result = await repairDirectCaptureManifests();
        if (result.failed > 0) throw new Error(`Failed to repair ${result.failed} direct capture manifest(s)`);
      },
      catch: (cause) => maintenanceIOError("direct-capture-repair", cause),
    }).pipe(Effect.uninterruptible);
    yield* Effect.tryPromise({
      try: () => runCompression(),
      catch: (cause) => maintenanceIOError("compression", cause),
    }).pipe(Effect.uninterruptible);
    yield* Effect.tryPromise({
      try: () => recoverPendingOpponentRemovalCleanup(),
      catch: (cause) => maintenanceIOError("opponent-removal-recovery", cause),
    }).pipe(Effect.uninterruptible);
    const settings = yield* Effect.sync(() => loadSettings());
    if (!isRecordingRetentionPolicyValid(settings)) {
      return yield* Effect.fail(new RecordingMaintenanceValidationError({
        operation: "retention",
        message: "Automatic deletion must be scheduled after automatic downsampling.",
      }));
    }
    if (settings.opponentRemovalEnabled) {
      const removal = yield* Effect.tryPromise({
        try: () => removeAgedOpponents(),
        catch: (cause) => maintenanceIOError("opponent-removal", cause),
      }).pipe(Effect.uninterruptible);
      if (removal.removedSessionIds.length > 0) console.log(`[Cleanup] Removed opponent data from ${removal.removedSessionIds.length} session(s), ${removal.freedBytes} bytes`);
      for (const { sessionIds, message } of removal.failed) console.error(`[Cleanup] Failed to remove opponent data from session(s) ${sessionIds.join(", ")}: ${message}`);
    }
    if (settings.sessionDownsampleEnabled && !isSessionActive()) {
      const status = yield* runScheduledSessionDownsampleEffect({
        mode: "older-than",
        olderThanDays: settings.sessionDownsampleAgeDays,
        targetHz: settings.sessionDownsampleFrequencyHz,
      });
      if (status.status === "partial" || status.status === "error") {
        return yield* Effect.fail(maintenanceIOError(
          "downsample",
          new Error(status.error ?? "Automatic recording downsampling failed"),
        ));
      }
    }
    if (settings.sessionCleanupEnabled && !isSessionActive()) {
      const cleanup = yield* Effect.tryPromise({
        try: () => executeSessionCleanup({ mode: "older-than", olderThanDays: settings.sessionCleanupAgeDays }),
        catch: (cause) => cause instanceof SessionCleanupBusyError
          ? new RecordingMaintenanceBusyError({ code: "MOVE_ACTIVE", message: cause.message })
          : maintenanceIOError("cleanup", cause),
      }).pipe(Effect.uninterruptible);
      if (cleanup.failed.length > 0) {
        return yield* Effect.fail(maintenanceIOError(
          "cleanup",
          new Error(`Failed to remove ${cleanup.failed.length} recording group(s)`),
        ));
      }
    }
    const orphanCount = yield* Effect.tryPromise({
      try: () => cleanupOrphanSessionFiles(isSessionActive),
      catch: (cause) => maintenanceIOError("orphan-cleanup", cause),
    }).pipe(Effect.uninterruptible);
    const stagedMotecCount = yield* Effect.tryPromise({
      try: () => cleanupExpiredStagedMotec(),
      catch: (cause) => maintenanceIOError("staged-import-cleanup", cause),
    }).pipe(Effect.uninterruptible);
    const downsampleTempCount = !isSessionActive()
      ? yield* Effect.tryPromise({
        try: () => cleanupInterruptedSessionDownsampleFiles(),
        catch: (cause) => maintenanceIOError("downsample-temp-cleanup", cause),
      }).pipe(Effect.uninterruptible)
      : 0;
    console.debug(orphanCount > 0 ? `[Cleanup] Removed ${orphanCount} orphan session file(s)` : "[Cleanup] No orphan session files found");
    if (stagedMotecCount > 0) console.debug(`[Cleanup] Removed ${stagedMotecCount} expired MoTeC staging director${stagedMotecCount === 1 ? "y" : "ies"}`);
    if (downsampleTempCount > 0) console.debug(`[Downsample] Removed ${downsampleTempCount} interrupted temporary file(s)`);
  });
}

function runAdmittedMaintenanceEffect(): Effect.Effect<void, MaintenanceError> {
  const runtime = getRecordingMaintenanceController();
  return Effect.gen(function* () {
    const admitted = yield* admitMaintenance(runtime, "maintenance");
    if (!admitted) return;
    yield* maintenancePassEffect().pipe(Effect.ensuring(releaseMaintenance(runtime)));
  });
}

export async function runSessionCaptureMaintenanceNow(): Promise<void> {
  const runtime = getRecordingMaintenanceController();
  const admitted = await runtime.managed.runPromise(admitMaintenance(runtime, "maintenance"));
  if (!admitted) throw new RecordingMaintenanceBusyError({ code: "MOVE_ACTIVE", message: "Recording storage operation is active" });
  const fiber = runtime.managed.runFork(maintenancePassEffect().pipe(Effect.ensuring(releaseMaintenance(runtime))));
  trackMaintenanceFiber(runtime, fiber);
  await runtime.managed.runPromise(Fiber.join(fiber));
}

export function sessionMaintenanceSchedule<E>(pass: Effect.Effect<void, E>): Effect.Effect<void, E> {
  const caughtPass = pass.pipe(
    Effect.catchCauseIf(
      (cause) => !Cause.hasInterrupts(cause),
      (cause) => Effect.sync(() => console.error("[Maintenance] Recording maintenance pass failed:", cause)),
    ),
  );
  return Effect.repeat(caughtPass, Schedule.spaced("5 minutes"));
}

export function startSessionCompressor(): void {
  if (maintenanceFiber) return;
  const runtime = getRecordingMaintenanceController();
  maintenanceFiber = trackMaintenanceFiber(runtime, runtime.managed.runFork(sessionMaintenanceSchedule(runAdmittedMaintenanceEffect())));
  startLmuOpponentIndexRuntime();
}

export async function stopSessionCompressor(): Promise<void> {
  maintenanceFiber = null;
  await stopLmuOpponentIndexRuntime();
  await disposeRecordingMaintenanceRuntime();
}
