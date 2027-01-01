/**
 * Background session compressor.
 *
 * Runs every 5 minutes. While no session is actively recording, stores captures
 * older than 30 minutes as zstd under the same name, also those that older
 * versions stored as gzip: single files, and the lap files of a published
 * manifest. Lap files are written in slices that can be read on their own.
 * Skips if a session is active to avoid competing with live writes.
 */
import { existsSync } from "node:fs";
import { lstat, readdir, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { Cause, Effect, Fiber, Schedule } from "effect";
import { readStoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import type { Manifest } from "@raceiq/capture-splitting";
import { getSingleFileCaptures, getStandaloneCaptureBundles } from "../db/session-queries";
import { readDb } from "@raceiq/db";
import { isSessionActive } from "../telemetry/live-pipeline";
import { and, eq, inArray, or, gt } from "drizzle-orm";
import { sessions, sessionCaptureSplitJobs, liveCaptures } from "@raceiq/db/schema";
import { recoverPendingOpponentRemovalCleanup, removeAgedOpponents } from "./opponent-removal";
import { cleanupOrphanSessionFiles, listSessionCaptureFiles, loadReferencedCapturePaths } from "./cleanup";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { repairDirectCaptureManifests } from "./direct-capture-repair";
import { cleanupExpiredStagedMotec } from "../motec/import-staging";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { executeSessionCleanup, SessionCleanupBusyError } from "./session-cleanup";
import { keepClassificationSource } from "./classification-migration";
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
import { fileIdentity } from "./gzip-swap";
import { loadCaptureManifest } from "./source-loader";
import { findLapsToSlice, sliceLapFile, type LapSlicingOutcome, type LapToSlice } from "./lap-slicer";
import { CAPTURE_TEMP_NAME, isKeptAsIs, UnreadableCaptureError, zstdCaptureFileInPlace } from "./zstd-swap";
import { acquireSessionSourceMutations } from "./source-mutation-activity";
import { preserveLmuOpponentIndex, startLmuOpponentIndexRuntime, stopLmuOpponentIndexRuntime } from "./lmu-opponent-index-runtime";

const COMPRESSION_DELAY_MS = 30 * 60 * 1000;
/** Manifest identity of bundles with nothing left to compress, so idle passes do not reopen their files. */
const settledBundles = new Map<string, string>();
/** Manifest identity of bundles whose files are all compressed but may still need slicing or conversion from gzip. */
const compressedBundles = new Map<string, string>();
/** Time one pass may spend on files that are already compressed, because it holds the maintenance lock. */
const RESLICE_BUDGET_MS = 60_000;
const SESSION_ACTIVE = "A session is active. Recordings are compressed after it ends.";
const INDEX_BUILDING = "Opponent laps of a recording are still being prepared. Compress it after that.";
const WORK_PENDING = "Some recordings are still being prepared. Compress them after that.";
const MIGRATION_PENDING = "Recordings are still being organized. Compress them after that.";
type MaintenanceError = RecordingMaintenanceBusyError | RecordingMaintenanceIOError | RecordingMaintenanceValidationError;

function maintenanceIOError(operation: string, cause: unknown): RecordingMaintenanceIOError {
  return new RecordingMaintenanceIOError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
  });
}

async function withSourceMutation<T>(sessionIds: readonly number[], operation: () => Promise<T>): Promise<T> {
  const releaseSources = await acquireSessionSourceMutations(sessionIds);
  try {
    return await operation();
  } finally {
    releaseSources();
  }
}

interface BundleFile {
  path: string;
  byteLength: number;
  encoding: "identity" | "gzip";
}

/** Why the current pass left files uncompressed. The maintenance lock runs one pass at a time. */
let skipReason: string | null = null;

function stopsForSession(): boolean {
  if (!isSessionActive()) return false;
  skipReason = SESSION_ACTIVE;
  return true;
}

async function removeLeftoverTemps(directory: string): Promise<void> {
  const names = await readdir(directory).catch((err) => {
    console.error(`[Compressor] Failed to list ${directory}:`, err);
    return [];
  });
  for (const name of names) {
    if (!CAPTURE_TEMP_NAME.test(name)) continue;
    await rm(join(directory, name), { force: true }).catch((err) => {
      console.error(`[Compressor] Failed to remove temporary file ${join(directory, name)}:`, err);
    });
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

async function sliceBundleLap(lap: LapToSlice, progress: BundleProgress): Promise<LapSlicingOutcome> {
  const outcome = await sliceLapFile(lap, () => progress.replaced.push(lap.path));
  if (outcome === "recording") skipReason = SESSION_ACTIVE;
  return outcome;
}

/**
 * Slices the file when it is given as a lap. A lap whose slicing broke is compressed like any other file, and cut again
 * after a restart. One that has to wait for the worker pool is left alone, so that it is only written once.
 */
async function compressBundleFile(file: BundleFile, lap: LapToSlice | undefined, progress: BundleProgress): Promise<LapSlicingOutcome> {
  try {
    const outcome = lap ? await sliceBundleLap(lap, progress) : "failed";
    if (outcome !== "failed") return outcome;
    const result = await zstdCaptureFileInPlace(file.path, file.byteLength, stopsForSession);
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
    const waits = stopsForSession() || Date.now() >= deadline;
    const outcome = waits ? "recording" : await compressBundleFile(file, laps.get(file.path), progress);
    if (outcome !== "done") {
      progress.sliced = false;
      return;
    }
  }
}

async function sliceCompressedLaps(laps: Iterable<LapToSlice>, deadline: number, progress: BundleProgress): Promise<void> {
  for (const lap of laps) {
    if (stopsForSession() || Date.now() >= deadline) {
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
    if (stopsForSession()) return { ...progress, compressed: false };
    const outcome = await compressBundleFile(file, laps.get(file.path), progress);
    if (outcome === "recording") return { ...progress, compressed: false };
    if (outcome === "unavailable") {
      skipReason ??= WORK_PENDING;
      progress.compressed = false;
    }
  }
  await convertGzippedFiles(files.filter(({ encoding }) => encoding === "gzip"), laps, resliceDeadline, progress);
  for (const { path } of files) laps.delete(path);
  await sliceCompressedLaps(laps.values(), resliceDeadline, progress);
  return progress;
}

async function isBundleIdle(manifestPath: string, sessionIds: number[], ageMs: number): Promise<boolean> {
  // Sessions record their start time; the manifest is last written when the recording is sealed.
  if (ageMs > 0 && Date.now() - (await stat(manifestPath)).mtimeMs < ageMs) return false;
  return !await waitsForCaptureWork(manifestPath, sessionIds);
}

function hasNoWorkLeft(manifestPath: string, identity: string, resliceDeadline: number): boolean {
  if (settledBundles.get(manifestPath) === identity) return true;
  return compressedBundles.get(manifestPath) === identity && Date.now() >= resliceDeadline;
}

function rememberBundle(manifestPath: string, identity: string, { compressed, sliced }: BundleProgress): void {
  if (!compressed) return;
  if (sliced) {
    settledBundles.set(manifestPath, identity);
    compressedBundles.delete(manifestPath);
  } else {
    compressedBundles.set(manifestPath, identity);
  }
}

/** Null when the opponent index of the recording is still being prepared. */
async function convertBundle(manifestPath: string, manifest: Manifest, gameId: string, sessionIds: number[], resliceDeadline: number): Promise<BundleProgress | null> {
  const directory = await realpath(dirname(manifestPath));
  await removeLeftoverTemps(directory);
  const files = await findBundleFilesToConvert(directory, manifest);
  const lapsToSlice = await findLapsToSlice(directory, manifest);
  let progress: BundleProgress = { replaced: [], compressed: true, sliced: true };
  if (files.length === 0 && lapsToSlice.length === 0) return progress;
  const compressFiles = async (): Promise<string[]> => {
    progress = await compressBundleFiles(files, lapsToSlice, resliceDeadline);
    return progress.replaced;
  };
  const finished = await withSourceMutation(sessionIds, async () => {
    if (gameId === "lmu") return preserveLmuOpponentIndex(manifestPath, compressFiles);
    await compressFiles();
    return true;
  });
  if (finished) return progress;
  if (files.length > 0) skipReason ??= INDEX_BUILDING;
  return null;
}

async function compressBundle(manifestPath: string, gameId: string, sessionIds: number[], ageMs: number, resliceDeadline: number): Promise<void> {
  if (!existsSync(manifestPath)) return;
  const identity = await fileIdentity(manifestPath);
  if (hasNoWorkLeft(manifestPath, identity, resliceDeadline)) return;
  if (!await isBundleIdle(manifestPath, sessionIds, ageMs)) return;
  const manifest = await loadCaptureManifest(manifestPath);
  if (manifest.version !== 3) return;
  const progress = await convertBundle(manifestPath, manifest, gameId, sessionIds, resliceDeadline);
  if (progress) rememberBundle(manifestPath, identity, progress);
}

async function compressBundles(ageMs: number, resliceDeadline: number): Promise<void> {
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
  for (const [manifestPath, { gameId, sessionIds }] of bundles) {
    if (stopsForSession()) return;
    try {
      await compressBundle(manifestPath, gameId, sessionIds, ageMs, resliceDeadline);
    } catch (err) {
      console.error(`[Compressor] Failed to compress capture bundle ${manifestPath}:`, err);
    }
  }
}

async function waitsForCaptureWork(rawFile: string, sessionIds: number[]): Promise<boolean> {
  if (!await hasActiveCaptureWork(rawFile, sessionIds)) return false;
  skipReason ??= WORK_PENDING;
  return true;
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

async function runManualCompression(userTriggered: boolean): Promise<string | null> {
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
  return runtime.managed.runPromise(Fiber.join(fiber));
}

/** Background-style compression: respects the 30-minute age filter. */
export async function runCompressionNow(): Promise<void> {
  await runManualCompression(false);
}

/**
 * User-triggered compression: ignores the age filter, compresses all uncompressed sessions. Returns why recordings may
 * still be uncompressed, or null when the pass got to all of them.
 */
export async function runUserCompressionNow(): Promise<string | null> {
  return runManualCompression(true);
}

async function runCompression(userTriggered = false): Promise<string | null> {
  return withSessionCaptureMaintenanceLock(async () => {
    skipReason = null;
    // Recording may have started while this pass waited for maintenance.
    if (isSessionActive()) return SESSION_ACTIVE;
    if (await hasPendingLayoutMigration()) return MIGRATION_PENDING;

    const ageMs = userTriggered ? 0 : COMPRESSION_DELAY_MS;
    const captures = await findSingleFileCaptures(ageMs);
    if (userTriggered) captures.push(...await findOrphanCaptures());
    for (const directory of new Set(captures.map(({ path }) => dirname(path)))) await removeLeftoverTemps(directory);

    await compressSingleFileCaptures(captures.filter(({ encoding }) => encoding === "identity"), Infinity);
    const resliceDeadline = Date.now() + RESLICE_BUDGET_MS;
    await compressBundles(ageMs, resliceDeadline);
    await compressSingleFileCaptures(captures.filter(({ encoding }) => encoding === "gzip"), resliceDeadline);
    return skipReason;
  });
}

interface SingleFileCapture {
  path: string;
  /** Empty for a file that no session uses. */
  sessionIds: number[];
  gameId: string | null;
  encoding: "identity" | "gzip";
}

async function convertibleEncoding(path: string): Promise<SingleFileCapture["encoding"] | null> {
  const info = await lstat(path).catch(() => null);
  if (!info?.isFile()) return null;
  const encoding = await readStoredEncoding(path);
  if (encoding !== "identity" && encoding !== "gzip") return null;
  return await isKeptAsIs(path) ? null : encoding;
}

async function describeSingleFileCapture(path: string): Promise<SingleFileCapture | null> {
  const encoding = await convertibleEncoding(path);
  if (!encoding) return null;
  const rows = await readDb.select({
    id: sessions.id, gameId: sessions.gameId, captureLayoutVersion: sessions.captureLayoutVersion, captureArchiveFile: sessions.captureArchiveFile,
  }).from(sessions).where(eq(sessions.rawFile, path)).all();
  // Layout 1 keeps the original of a published split. Other layouts read their files by stored position.
  if (rows.some((row) => (row.captureLayoutVersion ?? 1) !== 1 || row.captureArchiveFile != null)) return null;
  const sessionIds = rows.map(({ id }) => id);
  if (sessionIds.length === 0 || await waitsForCaptureWork(path, sessionIds)) return null;
  return { path, sessionIds, gameId: rows[0]!.gameId, encoding };
}

async function findSingleFileCaptures(ageMs: number): Promise<SingleFileCapture[]> {
  const captures: SingleFileCapture[] = [];
  for (const path of await getSingleFileCaptures(ageMs)) {
    try {
      const capture = await describeSingleFileCapture(path);
      if (capture) captures.push(capture);
    } catch (err) {
      console.error(`[Compressor] Failed to read capture ${path}:`, err);
    }
  }
  return captures;
}

/**
 * Captures on disk without a session row. Only a user-triggered pass looks for them, so that background passes do not
 * compress files that a session which just ended is still writing.
 */
async function findOrphanCaptures(): Promise<SingleFileCapture[]> {
  const referenced = await loadReferencedCapturePaths();
  const captures: SingleFileCapture[] = [];
  for (const path of await listSessionCaptureFiles()) {
    if (!/\.bin(?:\.gz)?$/.test(path) || referenced.has(resolve(path))) continue;
    try {
      const encoding = await convertibleEncoding(path);
      if (encoding) captures.push({ path, sessionIds: [], gameId: null, encoding });
    } catch (err) {
      console.error(`[Compressor] Failed to read orphan ${path}:`, err);
    }
  }
  return captures;
}

/** Returns the real paths of the files it replaced. */
async function convertSingleFileCapture(path: string): Promise<string[]> {
  const before = await stat(path);
  if (await zstdCaptureFileInPlace(path, null, stopsForSession) !== "replaced") return [];
  await keepClassificationSource(path, before);
  console.log(`[Compressor] ${path}: ${(before.size / 1024).toFixed(0)}KB → ${((await stat(path)).size / 1024).toFixed(0)}KB`);
  return [await realpath(path)];
}

async function compressSingleFileCaptures(captures: readonly SingleFileCapture[], deadline: number): Promise<void> {
  for (const { path, sessionIds, gameId } of captures) {
    if (stopsForSession() || Date.now() >= deadline) return;
    try {
      const convert = () => convertSingleFileCapture(path);
      await withSourceMutation(sessionIds, async () => {
        if (gameId !== "lmu") await convert();
        else if (!await preserveLmuOpponentIndex(path, convert)) skipReason ??= INDEX_BUILDING;
      });
    } catch (err) {
      console.error(`[Compressor] Failed to compress capture ${path}:`, err);
    }
  }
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
