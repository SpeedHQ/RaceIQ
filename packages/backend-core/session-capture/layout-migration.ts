import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { constants } from "node:fs";
import { chmod, copyFile, link, lstat, mkdir, open, readdir, realpath, rmdir, stat, unlink, utimes } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { replaceFile } from "@raceiq/capture-formats/session/durable-directory";
import { eq } from "drizzle-orm";
import { db, flushDatabaseToDisk, readDb } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { laps, sessions } from "@raceiq/db/schema";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { getAllGames } from "@raceiq/shared/games/registry";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { canonicalFilesystemPath, expectedDestination, inside, isCapture, journalFile, readJournal as readJournalUnlocked, validateLegacyPath } from "./layout-migration-journal";
import type { Journal, JournalEntry, LayoutMigrationProgress } from "./layout-migration-journal";
import { getRecordingDirectoryMoveStatus, preflightRecordingDirectoryMove, recoverRecordingDirectoryMove, relocateRecordingDirectoryUnderReservation } from "./relocate-recordings";
import { reserveRecordingStorageOperationWhenIdle } from "./storage-activity";
import { beginSessionSourceMutation, SessionSourceMutationActiveError } from "./source-mutation-activity";
import { readOnlineRecordingSource, tryBeginOnlineRecordingSourceMutation } from "@raceiq/db/online-recording-source-queries";
import { isSessionActive } from "./session-activity";

import { clearSessionCaptureCache } from "./source-loader";
import { cacheDelete } from "../db/telemetry-replay-storage";
import { invalidateClassificationMigrationSource } from "./classification-migration";
let active = false;
let progress: LayoutMigrationProgress = { status: "idle", done: 0, total: 0, migrated: 0, failed: 0, error: null };
let migrationGeneration = 0;
let stopping = false;
let migrationSettlement: Promise<void> | null = null;
let migrationAbort: AbortController | null = null;
const completionListeners = new Set<() => void>();
let journalQueue = Promise.resolve();
async function withJournalLock<T>(operation: () => Promise<T>): Promise<T> {
  const previous = journalQueue;
  const gate = Promise.withResolvers<void>();
  journalQueue = gate.promise;
  await previous;
  try { return await operation(); } finally { gate.resolve(); }
}
export function stopLayoutMigrationAdmission(): void {
  stopping = true;
  migrationGeneration++;
  migrationAbort?.abort(Object.assign(new Error("Server is stopping"), { code: "MIGRATION_STOPPING" }));
}
export async function drainLayoutMigration(): Promise<void> {
  await migrationSettlement;
}
export function subscribeLayoutMigrationComplete(listener: () => void): () => void {
  completionListeners.add(listener);
  return () => completionListeners.delete(listener);
}
function notifyLayoutMigrationComplete(): void {
  for (const listener of completionListeners) {
    try { listener(); } catch (error) { console.error("[LayoutMigration] Completion listener failed:", error); }
  }
}
async function fileHash(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
async function isLegacyCandidateFile(root: string, path: string, requireCaptureName = true): Promise<boolean> {
  if (!await validateLegacyPath(root, path, requireCaptureName)) return false;
  const directory = await lstat(dirname(path)).catch(() => null);
  const file = await lstat(path).catch(() => null);
  return Boolean(directory?.isDirectory() && !directory.isSymbolicLink() && file?.isFile() && !file.isSymbolicLink());
}

async function readJournal(): Promise<Journal | null> {
  return withJournalLock(readJournalUnlocked);
}
async function saveJournalUnlocked(journal: Journal): Promise<void> {
  const temp = `${journalFile}.${process.pid}.${randomUUID()}.tmp`;
  const handle = await open(temp, "wx", 0o600);
  try { await handle.writeFile(JSON.stringify(journal)); await handle.sync(); } finally { await handle.close(); }
  // Windows readers can briefly deny replacement of the journal. Keep the old
  // journal intact and retry the atomic rename; never unlink it to force a write.
  await replaceFile(temp, journalFile);
  try { const directory = await open(dirname(journalFile), "r"); try { await directory.sync(); } finally { await directory.close(); } } catch { /* Directory sync unavailable on some platforms. */ }
}
async function saveJournal(journal: Journal): Promise<void> {
  await withJournalLock(() => saveJournalUnlocked(journal));
}
async function findLegacyFiles(root: string): Promise<string[]> {
  const knownGames = new Set<string>(getAllGames().map((game) => game.id));
  const result: string[] = [];
  let games;
  try { games = await readdir(root, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return result; throw error; }
  for (const game of games) {
    if (!game.isDirectory() || game.name === "own" || game.name === "others" || !knownGames.has(game.name)) continue;
    const directory = join(root, game.name);
    let files;
    try { files = await readdir(directory, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    for (const file of files) if (file.isFile() && isCapture(file.name)) result.push(join(directory, file.name));
  }
  return result;
}
async function buildEntries(): Promise<JournalEntry[]> {
  const root = resolveRecordingDirectory();
  const legacy = await findLegacyFiles(root);
  const refs = await readDb.select({ id: sessions.id, gameId: sessions.gameId, ownership: sessions.ownership, rawFile: sessions.rawFile, captureArchiveFile: sessions.captureArchiveFile }).from(sessions).all();
  const referencedArchives = new Set(refs.flatMap((ref) => ref.captureArchiveFile ? [resolve(ref.captureArchiveFile)] : []));
  const unreferencedLegacy = legacy.filter((path) => !referencedArchives.has(resolve(path)));
  const grouped = new Map<string, typeof refs>();
  const filesystemRoot = await realpath(root).catch(() => root);
  const knownGames = new Set<string>(getAllGames().map((game) => game.id));
  for (const ref of refs) {
    if (!ref.rawFile) continue;
    const rawPath = resolve(ref.rawFile);
    const rawInfo = await lstat(rawPath).catch(() => null);
    if (!rawInfo?.isFile() || rawInfo.isSymbolicLink()) continue;
    const physicalPath = await canonicalFilesystemPath(rawPath).catch(() => null);
    if (!physicalPath || !inside(filesystemRoot, physicalPath)) continue;
    const parts = relative(filesystemRoot, physicalPath).split(sep);
    if (parts.length !== 2 || !knownGames.has(parts[0])) continue;
    const path = join(root, ...parts);
    if (!await isLegacyCandidateFile(root, path, false)) continue;
    const list = grouped.get(path) ?? [];
    list.push(ref);
    grouped.set(path, list);
  }
  const candidates = new Set(unreferencedLegacy);
  for (const path of grouped.keys()) candidates.add(path);
  const entries: JournalEntry[] = [];
  for (const source of candidates) {
    const stat = await lstat(source).catch(() => null);
    if (!stat?.isFile()) continue;
    const ownership = new Map<string, { owner: string; game: string }>();
    for (const ref of grouped.get(source) ?? []) ownership.set(`${ref.ownership === "others" ? "others" : "own"}\0${ref.gameId}`, { owner: ref.ownership === "others" ? "others" : "own", game: ref.gameId });
    if (!ownership.size) ownership.set(`own\0${relative(root, source).split(sep)[0]}`, { owner: "own", game: relative(root, source).split(sep)[0] });
    const destinations = [...ownership.values()].map(({ owner, game }) => expectedDestination(root, source, owner, game));
    const references = (grouped.get(source) ?? []).map((ref) => ({
      sessionId: ref.id, oldPath: resolve(ref.rawFile!), newPath: expectedDestination(root, source, ref.ownership, ref.gameId),
    }));
    entries.push({ source, digest: await fileHash(source), destinations, published: [], references, cutover: false });
  }
  return entries;
}

export async function getLayoutMigrationStatus(): Promise<{ directory: string; fileCount: number; sessionCount: number; destinationDirectory: string | null; progress: LayoutMigrationProgress & { phase: "waiting-for-session" | "organizing" | "relocating" | null } }> {
  const startedActive = active;
  let journal: Journal | null = null;
  let readError: string | null = null;
  try { journal = await readJournal(); } catch (error) { readError = error instanceof Error ? error.message : "Invalid migration journal"; }
  const entries = journal ? journal.entries : await buildEntries();
  const paths = new Set(entries.map((entry) => entry.source));
  const physicalPaths = new Set(await Promise.all(entries.map((entry) => canonicalFilesystemPath(entry.source).catch(() => entry.source))));
  const referenced = await readDb.select({ rawFile: sessions.rawFile }).from(sessions).all();
  let sessionCount = 0;
  for (const row of referenced) {
    if (!row.rawFile) continue;
    const path = resolve(row.rawFile);
    if (paths.has(path) || physicalPaths.has(await canonicalFilesystemPath(path).catch(() => path))) sessionCount++;
  }
  let reportedProgress: LayoutMigrationProgress & { phase: "waiting-for-session" | "organizing" | "relocating" | null } = { ...progress, phase: active ? progress.phase ?? "organizing" : null };
  if (journal && !startedActive && !active) reportedProgress = journal.progress.status === "running"
    ? { ...journal.progress, phase: journal.phase, status: "error", error: "Migration interrupted; retry explicitly to resume" }
    : { ...journal.progress, phase: journal.phase };
  if (readError && !startedActive && !active) reportedProgress = { ...reportedProgress, status: "error", error: readError };
  if (active) reportedProgress.status = "running";
  const move = getRecordingDirectoryMoveStatus();
  if (active && journal?.phase === "relocating" && move.state === "moving") {
    reportedProgress.done = move.completedFiles;
    reportedProgress.total = move.totalFiles;
    reportedProgress.phase = "relocating";
  }
  return { directory: resolveRecordingDirectory(), destinationDirectory: journal?.destination ?? null, fileCount: entries.filter((entry) => !entry.cutover).length, sessionCount, progress: reportedProgress };
}
export async function isLayoutMigrationReadyForStartup(): Promise<boolean> {
  const generation = migrationGeneration;
  const blocked = () => stopping || active || progress.status === "running" || progress.status === "partial" || progress.status === "error";
  if (blocked()) return false;
  if (await readJournal()) return false;
  const move = getRecordingDirectoryMoveStatus();
  if (move.state === "moving" || move.state === "error") return false;
  const root = resolveRecordingDirectory();
  if ((await findLegacyFiles(root)).length) return false;
  const knownGames = new Set<string>(getAllGames().map((game) => game.id));
  const filesystemRoot = await realpath(root).catch((error) => (error as NodeJS.ErrnoException).code === "ENOENT" ? root : Promise.reject(error));
  for (const ref of await readDb.select({ rawFile: sessions.rawFile }).from(sessions).all()) {
    if (!ref.rawFile) continue;
    const rawPath = resolve(ref.rawFile);
    const rawInfo = await lstat(rawPath).catch((error) => (error as NodeJS.ErrnoException).code === "ENOENT" ? null : Promise.reject(error));
    if (!rawInfo?.isFile() || rawInfo.isSymbolicLink()) continue;
    const physicalPath = await canonicalFilesystemPath(rawPath).catch((error) => (error as NodeJS.ErrnoException).code === "ENOENT" ? null : Promise.reject(error));
    if (!physicalPath || !inside(filesystemRoot, physicalPath)) continue;
    const parts = relative(filesystemRoot, physicalPath).split(sep);
    if (parts.length === 2 && knownGames.has(parts[0]) && await isLegacyCandidateFile(root, join(root, ...parts), false)) return false;
  }
  if (generation !== migrationGeneration || blocked()) return false;
  const journal = await readJournal();
  return generation === migrationGeneration && !blocked() && !journal
    && !["moving", "error"].includes(getRecordingDirectoryMoveStatus().state);
}
async function publish(source: string, target: string, digest: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.migration-tmp`;
  try {
    await copyFile(source, temp, constants.COPYFILE_EXCL);
    const metadata = await stat(source);
    await chmod(temp, metadata.mode & 0o777);
    await utimes(temp, metadata.atime, metadata.mtime);
    if (await fileHash(source) !== digest || await fileHash(temp) !== digest) throw new Error("Copied recording failed verification");
    // Windows requires write access when flushing file buffers.
    const file = await open(temp, "r+"); try { await file.sync(); } finally { await file.close(); }
    await link(temp, target);
    try { const dir = await open(dirname(target), "r"); try { await dir.sync(); } finally { await dir.close(); } } catch { /* Directory fsync may be unsupported. */ }
  } finally { await unlink(temp).catch(() => undefined); }
}
async function assertSafeDestinationParents(root: string, destination: string): Promise<void> {
  const parts = relative(root, destination).split(sep);
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = join(current, part);
    const parentStat = await lstat(current).catch(() => null);
    if (parentStat?.isSymbolicLink() || (parentStat && !parentStat.isDirectory())) throw new Error("Unsafe destination parent");
  }
}
/** Resumable: a destination that already holds the recording counts as published. */
async function publishDestinations(journal: Journal, entry: JournalEntry, sourceExists: boolean): Promise<void> {
  for (const destination of entry.destinations) {
    await assertSafeDestinationParents(journal.root, destination);
    const existingDestination = await lstat(destination).catch(() => null);
    if (existingDestination) {
      if (!existingDestination.isFile() || existingDestination.isSymbolicLink() || await fileHash(destination) !== entry.digest) throw Object.assign(new Error(`Destination already exists or changed: ${destination}`), { code: "DESTINATION_EXISTS" });
      if (!entry.published.includes(destination)) entry.published.push(destination);
      await saveJournal(journal);
      continue;
    }
    if (!sourceExists) throw new Error("Legacy source is missing before publication completed");
    if (entry.published.includes(destination)) throw new Error(`Published recording missing: ${destination}`);
    await publish(entry.source, destination, entry.digest);
    entry.published.push(destination);
    await saveJournal(journal);
  }
}
async function updateMigratedReferences(entry: JournalEntry): Promise<void> {
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    for (const reference of entry.references) {
      const row = await tx.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, reference.sessionId)).get();
      if (!row) continue;
      if (resolve(row.rawFile ?? "") === resolve(reference.oldPath)) await tx.update(sessions).set({ rawFile: reference.newPath }).where(eq(sessions.id, reference.sessionId)).run();
      else if (resolve(row.rawFile ?? "") !== resolve(reference.newPath)) throw new Error("Session recording reference changed during migration");
    }
  }));
}
/** False when an earlier run already deleted the source; throws when it is not the recording that was journaled. */
async function verifyLegacySource(entry: JournalEntry): Promise<boolean> {
  const sourceStat = await lstat(entry.source).catch(() => null);
  if (!sourceStat) return false;
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) throw new Error("Unsafe legacy source");
  if (await fileHash(entry.source) !== entry.digest) throw new Error("Legacy recording changed since migration was journaled");
  return true;
}
/** The legacy source is deleted last, after every copy and database reference is confirmed. */
async function migrateEntry(journal: Journal, entry: JournalEntry): Promise<void> {
  const sourceExists = await verifyLegacySource(entry);
  await publishDestinations(journal, entry, sourceExists);
  await updateMigratedReferences(entry);
  const changedSources = new Set(entry.references.flatMap(({ oldPath, newPath }) => [oldPath, newPath]));
  for (const source of changedSources) await invalidateClassificationMigrationSource(source);
  for (const target of entry.destinations) if (await fileHash(target) !== entry.digest) throw new Error(`Published recording changed: ${target}`);
  for (const reference of entry.references) for (const lap of await readDb.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, reference.sessionId)).all()) cacheDelete(lap.id);
  clearSessionCaptureCache();
  if (sourceExists) {
    // After a power cut the database could otherwise point to the source again.
    if (!await flushDatabaseToDisk()) throw new Error("The database is in use, so the old recording was kept. Try again");
    await unlink(entry.source);
  }
  entry.cutover = true;
  progress.migrated++;
  await rmdir(dirname(entry.source)).catch(() => undefined);
}
async function migrateOwnedEntry(journal: Journal, entry: JournalEntry): Promise<void> {
  const releases: Array<() => void> = [];
  const sessionIds = [...new Set(entry.references.map((reference) => reference.sessionId))];
  try {
    for (const sessionId of sessionIds) releases.push(beginSessionSourceMutation(sessionId));
    for (const sessionId of sessionIds) {
      if (await tryBeginOnlineRecordingSourceMutation(sessionId)) continue;
      if (await readOnlineRecordingSource(sessionId)) throw new SessionSourceMutationActiveError(sessionId);
    }
    await migrateEntry(journal, entry);
  } finally {
    for (const release of releases.reverse()) release();
  }
}
export async function startLayoutMigration(directory?: string): Promise<void> {
  if (stopping) throw Object.assign(new Error("Server is stopping"), { code: "MIGRATION_STOPPING" });
  if (active) throw Object.assign(new Error("Layout migration is already running"), { code: "MIGRATION_ACTIVE" });
  migrationGeneration++;
  active = true;
  const controller = new AbortController();
  migrationAbort = controller;
  const { signal } = controller;
  let release: (() => void) | undefined;
  let admitted = false;
  let admissionError: unknown;
  let admissionFailed = false;
  const { promise: admission, resolve: admit, reject: rejectAdmission } = Promise.withResolvers<void>();
  progress = { status: "running", phase: isSessionActive() ? "waiting-for-session" : "organizing", done: 0, total: 0, migrated: 0, failed: 0, error: null };
  // Register settlement before reservation or session waits can yield to shutdown.
  migrationSettlement = Promise.resolve().then(async () => {
    release = await reserveRecordingStorageOperationWhenIdle("layout-migration", signal);
    while (true) {
      signal.throwIfAborted();
      if (isSessionActive()) {
        progress.phase = "waiting-for-session";
        await delay(250, undefined, { signal });
        continue;
      }
      const completed = await withSessionCaptureMaintenanceLock(async () => {
        signal.throwIfAborted();
        if (isSessionActive()) return false;
        progress.phase = "organizing";
        const existing = await readJournal();
        if (existing && directory !== undefined && await canonicalFilesystemPath(directory) !== await canonicalFilesystemPath(existing.destination)) {
          throw Object.assign(new Error("Finish the previously selected destination first"), { code: "LAYOUT_MIGRATION_PENDING" });
        }
        await recoverRecordingDirectoryMove();
        const preflight = await preflightRecordingDirectoryMove(existing ? existing.destination : directory ?? resolveRecordingDirectory());
        const journal: Journal = existing ?? { version: 1, root: resolveRecordingDirectory(), destination: preflight.destination, phase: "organizing", entries: await buildEntries(), progress };
        const migrated = journal.entries.filter((entry) => entry.cutover).length;
        progress = { status: "running", phase: journal.phase, done: migrated, total: journal.entries.length, migrated, failed: 0, error: null };
        journal.progress = { ...progress };
        await saveJournal(journal);
        admit();
        admitted = true;
        for (const entry of journal.entries) {
          if (entry.cutover) continue;
          try {
            await migrateOwnedEntry(journal, entry);
          } catch (error) { progress.failed++; progress.error = error instanceof Error ? error.message : "Layout migration failed"; }
          progress.done++;
          journal.progress = { ...progress };
          await saveJournal(journal);
        }
        if (progress.failed) { progress.status = "partial"; journal.progress = { ...progress }; await saveJournal(journal); return true; }
        journal.phase = "relocating";
        progress.phase = "relocating";
        journal.progress = { ...progress };
        await saveJournal(journal);
        if (journal.destination !== journal.root) await relocateRecordingDirectoryUnderReservation(journal.destination);
        progress.status = "success";
        progress.phase = null;
        journal.progress = { ...progress };
        await withJournalLock(() => unlink(journalFile));
        return true;
      });
      if (completed) return;
    }
  }).catch(async (caught) => {
    const error = signal.aborted ? signal.reason : caught;
    progress.status = "error";
    progress.error = error instanceof Error ? error.message : "Layout migration failed";
    progress.phase = null;
    if (!admitted) {
      admissionError = error;
      admissionFailed = true;
    }
    if (!release) return;
    try {
      const journal = await readJournal();
      if (journal) {
        journal.progress = { ...progress };
        await saveJournal(journal);
      }
    } catch {
      // Admission rejection must not depend on failure-state persistence.
    }
  }).finally(() => {
    release?.();
    migrationAbort = null;
    active = false;
    if (progress.status === "success" && !admissionFailed) notifyLayoutMigrationComplete();
    if (admissionFailed) rejectAdmission(admissionError);
  });
  await admission;
}
