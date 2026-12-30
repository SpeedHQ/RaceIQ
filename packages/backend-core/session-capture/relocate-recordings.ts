import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { constants } from "node:fs";
import type { BigIntStats, Stats } from "node:fs";
import { copyFile, lstat, mkdir, open, readFile, realpath, rename, rm, readdir, unlink, rmdir, link, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, parse, relative, resolve, sep } from "node:path";
import { eq, inArray, sql } from "drizzle-orm";
import { cacheDelete } from "../db/telemetry-replay-storage";
import { clearSessionCaptureCache } from "./source-loader";
import { getSessionCaptureSourceRevision, recordedLapSelection, recordedLapWindows } from "../db/session-queries";
import { laps, sessions, sessionCaptureSplitJobs, liveCaptures } from "@raceiq/db/schema";
import { db, flushDatabaseToDisk, readDb } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { isSessionActive } from "./session-activity";
import { reserveRecordingStorageOperation } from "./storage-activity";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { enqueueLmuOpponentIndex, invalidateLmuOpponentIndexUnderFence } from "./lmu-opponent-index-runtime";
import { canonicalFilesystemPath, hasPendingLayoutMigration, inside as isContained } from "./layout-migration-journal";
import { beginSessionSourceMutation, SessionSourceMutationActiveError } from "./source-mutation-activity";
import { readOnlineRecordingSource, tryBeginOnlineRecordingSourceMutation } from "@raceiq/db/online-recording-source-queries";

export type RecordingDirectoryMoveStatus = { operationId: string | null; state: "idle" | "moving" | "complete" | "error"; phase: "copying" | "committing" | "removing-sources" | null; completedFiles: number; totalFiles: number; directory: string; code: string | null; error: string | null };
type Entry = { source: string; destination: string; size: number; sha256: string; published: boolean; publication?: { dev: string; ino: string } };
type ReferenceField = "rawFile" | "captureManifestFile" | "captureArchiveFile" | "sourcePath" | "archivePath" | "stagingPath";
type JournalReference = { sessionId: number; table?: "sessions" | "sessionCaptureSplitJobs" | "liveCaptures"; field?: ReferenceField; oldPath: string; newPath: string };
type Journal = { version: 1; operationId: string; oldDirectory: string; newDirectory: string; oldSetting: string | null; entries: Entry[]; references: JournalReference[] };
type MoveTestHooks = Partial<{ copyFile: typeof copyFile; saveSettings: typeof saveSettings; unlink: typeof unlink; isSessionActive: typeof isSessionActive }>;
const defaultMoveHooks: Required<MoveTestHooks> = { copyFile, saveSettings, unlink, isSessionActive };
const journalPath = resolve(resolveDataDir(), "recording-directory-move.json");
let status: RecordingDirectoryMoveStatus = { operationId: null, state: "idle", phase: null, completedFiles: 0, totalFiles: 0, directory: resolveRecordingDirectory(), code: null, error: null };
let active = false;
async function hashFile(path: string): Promise<{ size: number; sha256: string }> {
  const hash = createHash("sha256"); let size = 0;
  for await (const chunk of createReadStream(path)) { size += chunk.length; hash.update(chunk); }
  return { size, sha256: hash.digest("hex") };
}
async function holdsRecording(path: string, entry: Entry): Promise<boolean> {
  const digest = await hashFile(path);
  return digest.size === entry.size && digest.sha256 === entry.sha256;
}
/** Whether this move wrote the file; journals from older versions recorded no identity to compare. */
function isPublishedFile(info: BigIntStats, publication: Entry["publication"]): boolean {
  return info.isFile() && (!publication || String(info.dev) === publication.dev && String(info.ino) === publication.ino);
}
async function persistJournal(journal: Journal): Promise<void> {
  const temporary = `${journalPath}.${journal.operationId}.tmp`;
  try {
    const handle = await open(temporary, "wx");
    try { await handle.writeFile(JSON.stringify(journal)); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, journalPath);
    try { const directory = await open(dirname(journalPath), "r"); try { await directory.sync(); } finally { await directory.close(); } } catch { /* Directory fsync is not supported on every platform. */ }
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
async function canonicalExistingParent(path: string): Promise<string> {
  let current = resolve(path);
  while (true) {
    try { return await realpath(current); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}
const JOURNAL_REFERENCE_FIELDS = new Map<JournalReference["table"], ReadonlyArray<JournalReference["field"]>>([
  ["sessions", ["rawFile", "captureManifestFile", "captureArchiveFile"]],
  ["sessionCaptureSplitJobs", ["sourcePath", "stagingPath"]],
  ["liveCaptures", ["sourcePath", "archivePath"]],
]);
const LEGACY_ENTRY_KEYS = ["source", "destination", "size", "sha256"];
const ENTRY_KEYS = [...LEGACY_ENTRY_KEYS, "published"];
const PUBLISHED_ENTRY_KEYS = [...ENTRY_KEYS, "publication"];
const LEGACY_REFERENCE_KEYS = ["sessionId", "oldPath", "newPath"];
const REFERENCE_KEYS = [...LEGACY_REFERENCE_KEYS, "table", "field"];
function hasExactKeys(record: object, keys: string[]): boolean {
  return Object.keys(record).length === keys.length && keys.every((key) => Object.hasOwn(record, key));
}
function isAbsolutePath(path: unknown): path is string {
  return typeof path === "string" && isAbsolute(path);
}
/** The destination keeps the source's place below the root, and the source is not already in the new root. */
function isMirroredPath(oldRoot: string, newRoot: string, source: string, destination: string): boolean {
  return isContained(oldRoot, source) && !isContained(newRoot, source) && destination === resolve(newRoot, relative(oldRoot, source));
}
function isValidPublication(publication: Entry["publication"]): boolean {
  return !!publication && typeof publication === "object" && hasExactKeys(publication, ["dev", "ino"])
    && typeof publication.dev === "string" && typeof publication.ino === "string";
}
/** Older versions wrote entries without the publication state, or without the published file's identity. */
function hasKnownEntryFields(entry: Entry): boolean {
  if (hasExactKeys(entry, LEGACY_ENTRY_KEYS)) return true;
  if (typeof entry.published !== "boolean") return false;
  return hasExactKeys(entry, ENTRY_KEYS) || hasExactKeys(entry, PUBLISHED_ENTRY_KEYS) && isValidPublication(entry.publication);
}
function hasValidDigest(entry: Entry): boolean {
  return Number.isSafeInteger(entry.size) && entry.size >= 0 && typeof entry.sha256 === "string" && /^[a-f0-9]{64}$/.test(entry.sha256);
}
function isValidEntryShape(entry: Entry, oldRoot: string, newRoot: string): boolean {
  if (!hasKnownEntryFields(entry) || !hasValidDigest(entry)) return false;
  if (!isAbsolutePath(entry.source) || !isAbsolutePath(entry.destination)) return false;
  const destination = resolve(entry.destination);
  return isContained(newRoot, destination) && isMirroredPath(oldRoot, newRoot, resolve(entry.source), destination);
}
async function isFileOrMissing(path: string): Promise<boolean> {
  try { return (await lstat(path)).isFile(); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ENOENT"; }
}
async function hasParentInside(root: string, path: string): Promise<boolean> {
  try {
    const parent = await canonicalExistingParent(dirname(path));
    return parent === root || isContained(root, parent);
  } catch { return false; }
}
/** Neither path leaves its root through a link or is occupied by anything but a file. */
async function hasSafeLocations(oldRoot: string, source: string, newRoot: string, destination: string): Promise<boolean> {
  if (await hasSymlinkDirectory(oldRoot, source) || await hasSymlinkDirectory(newRoot, destination)) return false;
  if (!(await isFileOrMissing(source)) || !(await isFileOrMissing(destination))) return false;
  return await hasParentInside(oldRoot, source) && await hasParentInside(newRoot, destination);
}
async function hasValidEntries(entries: Entry[], oldRoot: string, newRoot: string): Promise<boolean> {
  const entrySources = new Set<string>(), entryDestinations = new Set<string>();
  for (const entry of entries) {
    if (!isValidEntryShape(entry, oldRoot, newRoot)) return false;
    const source = resolve(entry.source), destination = resolve(entry.destination);
    if (entrySources.has(source) || entryDestinations.has(destination)) return false;
    if (!(await hasSafeLocations(oldRoot, source, newRoot, destination))) return false;
    entrySources.add(source); entryDestinations.add(destination);
  }
  return true;
}
/** Older versions relocated only `sessions.rawFile`, so their references name no column. */
function hasKnownReferenceFields(reference: JournalReference): boolean {
  if (hasExactKeys(reference, LEGACY_REFERENCE_KEYS)) return true;
  return hasExactKeys(reference, REFERENCE_KEYS) && !!JOURNAL_REFERENCE_FIELDS.get(reference.table)?.includes(reference.field);
}
function isValidReferenceShape(value: unknown): value is JournalReference {
  if (!value || typeof value !== "object") return false;
  const reference = value as JournalReference;
  return hasKnownReferenceFields(reference) && Number.isSafeInteger(reference.sessionId) && reference.sessionId > 0
    && isAbsolutePath(reference.oldPath) && isAbsolutePath(reference.newPath);
}
/** The path itself when the recording or its root no longer exists; null when either cannot be inspected. */
async function canonicalRecordingPath(root: string, path: string): Promise<string | null> {
  try {
    if (!(await lstat(root)).isDirectory()) return null;
    return await canonicalFilesystemPath(path);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? path : null;
  }
}
async function hasValidReferences(references: unknown[], oldRoot: string, newRoot: string): Promise<boolean> {
  const referenceKeys = new Set<string>();
  for (const reference of references) {
    if (!isValidReferenceShape(reference)) return false;
    const key = `${reference.table ?? "sessions"}\0${reference.field ?? "rawFile"}\0${reference.sessionId}`;
    const newPath = resolve(reference.newPath);
    if (referenceKeys.has(key) || !isContained(newRoot, newPath)) return false;
    const canonicalPath = await canonicalRecordingPath(oldRoot, resolve(reference.oldPath));
    if (canonicalPath === null || !isMirroredPath(oldRoot, newRoot, canonicalPath, newPath)) return false;
    referenceKeys.add(key);
  }
  return true;
}
async function isValidJournal(value: unknown): Promise<boolean> {
  if (!value || typeof value !== "object") return false;
  const journal = value as Journal;
  if (!hasExactKeys(journal, ["version", "operationId", "oldDirectory", "newDirectory", "oldSetting", "entries", "references"])
    || journal.version !== 1 || typeof journal.operationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(journal.operationId)
    || typeof journal.oldDirectory !== "string" || typeof journal.newDirectory !== "string"
    || !isAbsolute(journal.oldDirectory) || !isAbsolute(journal.newDirectory)
    || (journal.oldSetting !== null && typeof journal.oldSetting !== "string")
    || !Array.isArray(journal.entries) || !Array.isArray(journal.references)) return false;
  const oldRoot = resolve(journal.oldDirectory), newRoot = resolve(journal.newDirectory);
  if (oldRoot !== journal.oldDirectory || newRoot !== journal.newDirectory || oldRoot === newRoot || isContained(newRoot, oldRoot)) return false;
  const dataRoot = await realpath(resolveDataDir()).catch(() => "");
  if (!dataRoot) return false;
  const nestedDestination = isContained(oldRoot, newRoot) && isContained(dataRoot, oldRoot);
  const oldRootReserved = oldRoot === parse(oldRoot).root || oldRoot === dataRoot || isContained(oldRoot, dataRoot);
  const newRootReserved = newRoot === parse(newRoot).root || newRoot === dataRoot || isContained(newRoot, dataRoot)
    || isContained(dataRoot, newRoot) && !nestedDestination;
  if (oldRootReserved || newRootReserved) return false;
  return await hasValidEntries(journal.entries, oldRoot, newRoot) && await hasValidReferences(journal.references, oldRoot, newRoot);
}
async function validateDirectory(input: string): Promise<string> {
  if (typeof input !== "string" || !input.trim() || input.includes("\0") || !isAbsolute(input)) throw Object.assign(new Error("Directory must be an absolute path"), { code: "INVALID_DIRECTORY" });
  const requested = resolve(input);
  let canonical: string;
  try { canonical = await realpath(requested); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await mkdir(requested, { recursive: true });
    canonical = await realpath(requested);
  }
  if (!(await lstat(canonical)).isDirectory()) throw Object.assign(new Error("Path is not a directory"), { code: "INVALID_DIRECTORY" });
  const dataDir = await realpath(resolveDataDir());
  const current = await realpath(resolveRecordingDirectory()).catch((error) => (error as NodeJS.ErrnoException).code === "ENOENT" ? resolve(resolveRecordingDirectory()) : Promise.reject(error));
  const nestedDataDestination = isContained(current, canonical) && isContained(dataDir, current);
  if (canonical === parse(canonical).root || canonical === dataDir || canonical !== current && (isContained(canonical, dataDir) || isContained(dataDir, canonical) && !nestedDataDestination)) throw Object.assign(new Error("Directory is reserved"), { code: "INVALID_DIRECTORY" });
  if (canonical !== current) {
    const probe = resolve(canonical, `.raceiq-link-probe-${randomUUID()}`);
    const linkedProbe = `${probe}.link`;
    const handle = await open(probe, "wx");
    try {
      await handle.sync();
      await link(probe, linkedProbe);
    } catch (error) {
      if (["ENOTSUP", "EOPNOTSUPP", "EXDEV", "EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) {
        throw Object.assign(new Error("Destination filesystem does not support hard links required for safe recording relocation"), { code: "UNSUPPORTED_FILESYSTEM" });
      }
      throw error;
    } finally {
      await handle.close();
      await rm(linkedProbe, { force: true });
      await rm(probe, { force: true });
    }
  }
  return canonical;
}
export async function preflightRecordingDirectoryMove(directory: string): Promise<{ current: string; destination: string; containsFiles: boolean }> {
  const destination = await validateDirectory(directory);
  const raw = resolveRecordingDirectory();
  const current = await realpath(raw).catch((error) => (error as NodeJS.ErrnoException).code === "ENOENT" ? resolve(raw) : Promise.reject(error));
  if (isContained(destination, current)) throw Object.assign(new Error("Recording folders cannot contain one another"), { code: "INVALID_DIRECTORY" });
  return { current, destination, containsFiles: current !== destination && (await readdir(destination)).length > 0 };
}

export async function relocateRecordingDirectoryUnderReservation(directory: string): Promise<void> {
  const requested = await validateDirectory(directory);
  const current = await realpath(resolveRecordingDirectory()).catch((error) => (error as NodeJS.ErrnoException).code === "ENOENT" ? resolve(resolveRecordingDirectory()) : Promise.reject(error));
  if (requested === current) return;
  if (isContained(requested, current)) throw Object.assign(new Error("Recording folders cannot contain one another"), { code: "INVALID_DIRECTORY" });
  const operationId = randomUUID();
  status = { operationId, state: "moving", phase: "copying", completedFiles: 0, totalFiles: 0, directory: current, code: null, error: null };
  try {
    await executeMove(requested, operationId, defaultMoveHooks);
    status = { ...status, state: "complete", phase: null, directory: resolveRecordingDirectory() };
  } catch (error) {
    const rawCode = error instanceof Error && "code" in error ? String(error.code) : "STORAGE_IO_ERROR";
    status = { ...status, state: "error", phase: null, code: rawCode, error: error instanceof Error ? error.message : String(error), directory: resolveRecordingDirectory() };
    throw error;
  }
}
async function enumerate(root: string, excluded?: string): Promise<string[]> {
  const found: string[] = [];
  async function visit(directory: string): Promise<void> {
    for (const name of await readdir(directory)) {
      const path = resolve(directory, name);
      if (excluded && (path === excluded || isContained(excluded, path))) continue;
      const info = await lstat(path);
      if (info.isDirectory() && !name.endsWith(".opponent-index")) await visit(path);
      else if (info.isFile() && (name.endsWith(".bin") || name.endsWith(".bin.gz") || name.endsWith(".motec.zip"))) found.push(path);
    }
  }
  try { await visit(root); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  return found;
}
async function hasSymlinkDirectory(root: string, path: string): Promise<boolean> {
  const parts = relative(root, path).split(sep).slice(0, -1);
  let current = root;
  for (const part of parts) {
    current = resolve(current, part);
    try {
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  return false;
}
async function updateReferences(references: Journal["references"], pathKey: "oldPath" | "newPath"): Promise<void> {
  const sourceMetadata = new Map<string, Stats | null>();
  for (const reference of references) {
    if (reference.table !== "sessionCaptureSplitJobs" || reference.field !== "sourcePath") continue;
    const sourcePath = reference[pathKey];
    if (sourceMetadata.has(sourcePath)) continue;
    sourceMetadata.set(sourcePath, await stat(sourcePath).catch((error) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      return null;
    }));
  }
  await withDatabaseWrite(() => db.transaction(async (tx) => {
    for (const rawReference of references) {
      const reference = { ...rawReference, table: rawReference.table ?? "sessions", field: rawReference.field ?? "rawFile" };
      if (reference.table === "sessions") {
        await tx.update(sessions).set({ [reference.field]: reference[pathKey] }).where(eq(sessions.id, reference.sessionId)).run();
      } else if (reference.table === "sessionCaptureSplitJobs") {
        const job = await tx.select({ status: sessionCaptureSplitJobs.status })
          .from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, reference.sessionId)).get();
        if (reference.field === "sourcePath" && job?.status === "queued") {
          const sourcePath = reference[pathKey];
          const source = sourceMetadata.get(sourcePath);
          if (!source) {
            await tx.update(sessionCaptureSplitJobs).set({ sourcePath })
              .where(eq(sessionCaptureSplitJobs.sessionId, reference.sessionId)).run();
          } else {
            const [session, lapRows] = await Promise.all([
              tx.select({ gameId: sessions.gameId, originalActivityId: sessions.originalActivityId, originalSourceRevision: sessions.originalSourceRevision }).from(sessions).where(eq(sessions.id, reference.sessionId)).get(),
              tx.select(recordedLapSelection).from(laps).where(eq(laps.sessionId, reference.sessionId)).all(),
            ]);
            if (!session) throw new Error(`Split job session ${reference.sessionId} disappeared during recording relocation`);
            const windows = recordedLapWindows(lapRows, session);
            const pendingSourceRevision = getSessionCaptureSourceRevision(source, windows, session.gameId);
            await tx.update(sessionCaptureSplitJobs).set({ sourcePath, pendingSourceRevision })
              .where(eq(sessionCaptureSplitJobs.sessionId, reference.sessionId)).run();
          }
        } else if (reference.field === "sourcePath") {
          await tx.update(sessionCaptureSplitJobs).set({ sourcePath: reference[pathKey] })
            .where(eq(sessionCaptureSplitJobs.sessionId, reference.sessionId)).run();
        } else {
          await tx.update(sessionCaptureSplitJobs).set({ stagingPath: reference[pathKey] })
            .where(eq(sessionCaptureSplitJobs.sessionId, reference.sessionId)).run();
        }
      } else {
        await tx.update(liveCaptures).set({ [reference.field]: reference[pathKey] }).where(eq(liveCaptures.sessionId, reference.sessionId)).run();
      }
    }
  }));
  clearSessionCaptureCache();
  for (const reference of references) {
    const rows = await readDb.select({ id: laps.id }).from(laps).where(eq(laps.sessionId, reference.sessionId)).all();
    for (const row of rows) cacheDelete(row.id);
  }
}
async function removeEmptySourceDirs(root: string, entries: Entry[]): Promise<void> {
  const dirs = new Set(entries.map((entry) => dirname(entry.source)).filter((path) => isContained(root, path)).sort((a, b) => b.length - a.length));
  for (const dir of dirs) {
    try { await rmdir(dir); } catch (error) { const code = (error as NodeJS.ErrnoException).code; if (code !== "ENOENT" && code !== "ENOTEMPTY") throw error; }
  }
}
async function invalidateRelocatedOpponentIndexes(journal: Journal): Promise<string[]> {
  const references = journal.references.filter((reference) =>
    (reference.table ?? "sessions") === "sessions" &&
    ["rawFile", "captureManifestFile"].includes(reference.field ?? "rawFile"),
  );
  const sessionIds = [...new Set(references.map((reference) => reference.sessionId))];
  if (!sessionIds.length) return [];
  const rows = await readDb.select({ id: sessions.id, gameId: sessions.gameId })
    .from(sessions).where(inArray(sessions.id, sessionIds)).all();
  const lmuSessions = new Set(rows.filter((row) => row.gameId === "lmu").map((row) => row.id));
  const paths = references.filter((reference) => lmuSessions.has(reference.sessionId))
    .map(({ oldPath, newPath }) => ({ oldPath: resolve(oldPath), newPath: resolve(newPath) }));
  const oldSources = new Set(paths.map(({ oldPath }) => oldPath));
  const newSources = new Set(paths.map(({ newPath }) => newPath));
  for (const sourcePath of oldSources) {
    await invalidateLmuOpponentIndexUnderFence(sourcePath);
    await rm(resolve(`${sourcePath}.opponent-index`), { recursive: true, force: true });
  }
  for (const sourcePath of newSources) {
    if (!oldSources.has(sourcePath)) await invalidateLmuOpponentIndexUnderFence(sourcePath);
  }
  return [...newSources];
}

async function cleanupSources(journal: Journal, removeSource: typeof unlink = unlink): Promise<void> {
  // After a power cut the database could otherwise point to the old folder again.
  if (!await flushDatabaseToDisk()) {
    throw Object.assign(new Error("The database is in use, so the old recordings were kept"), { code: "SOURCE_CLEANUP_FAILED" });
  }
  const relocatedOpponentSources = await invalidateRelocatedOpponentIndexes(journal);
  const residual: string[] = [];
  for (const entry of journal.entries) {
    try {
      if (await holdsRecording(entry.source, entry)) await removeSource(entry.source);
      else residual.push(entry.source);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") residual.push(entry.source);
    }
  }
  if (residual.length) throw Object.assign(new Error(`Unable to remove source recordings: ${residual.join(", ")}`), { code: "SOURCE_CLEANUP_FAILED" });
  await removeEmptySourceDirs(journal.oldDirectory, journal.entries);
  for (const sourcePath of relocatedOpponentSources) enqueueLmuOpponentIndex(sourcePath);
  await rm(journalPath, { force: true });
}
async function cleanupOwnedTemporary(entry: Entry, operationId: string, root: string): Promise<void> {
  if (!entry.publication) return;
  const temporary = `${entry.destination}.move-${operationId}.tmp`;
  if (await hasSymlinkDirectory(root, temporary)) return;
  const info = await lstat(temporary, { bigint: true }).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  });
  if (!info || !isPublishedFile(info, entry.publication)) return;
  if (await holdsRecording(temporary, entry)) await rm(temporary);
}
/** A member that no longer exists is skipped, so its manifest and the other members still move. */
async function addManifestMember(files: Set<string>, oldDirectory: string, manifestPath: string, member: string): Promise<void> {
  const path = resolve(dirname(manifestPath), member);
  if (!isContained(oldDirectory, path) || await hasSymlinkDirectory(oldDirectory, path)) return;
  try {
    if ((await lstat(path)).isFile()) files.add(await realpath(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}
async function addManifestMembers(files: Set<string>, oldDirectory: string, manifestPath: string): Promise<void> {
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    archiveFile?: unknown;
    opponentCompanion?: { file?: unknown };
    chunks?: Array<{ path?: unknown }>;
  };
  if (typeof manifest.archiveFile === "string") {
    await addManifestMember(files, oldDirectory, manifestPath, manifest.archiveFile);
  }
  const companionFile = manifest.opponentCompanion?.file;
  if (typeof companionFile === "string" && basename(companionFile) === companionFile) {
    await addManifestMember(files, oldDirectory, manifestPath, companionFile);
  }
  for (const chunk of manifest.chunks ?? []) {
    if (typeof chunk.path === "string") await addManifestMember(files, oldDirectory, manifestPath, chunk.path);
  }
}
/** Lists every file to move and every database path to rewrite, without changing either. */
async function collectRelocation(oldDirectory: string, lexicalOldDirectory: string, newDirectory: string): Promise<{ files: Set<string>; references: JournalReference[] }> {
  const [rows, jobs, captures] = await Promise.all([
    readDb.select({ id: sessions.id, rawFile: sessions.rawFile, captureManifestFile: sessions.captureManifestFile, captureArchiveFile: sessions.captureArchiveFile }).from(sessions).all(),
    readDb.select({ sessionId: sessionCaptureSplitJobs.sessionId, sourcePath: sessionCaptureSplitJobs.sourcePath, stagingPath: sessionCaptureSplitJobs.stagingPath }).from(sessionCaptureSplitJobs).all(),
    readDb.select({ sessionId: liveCaptures.sessionId, sourcePath: liveCaptures.sourcePath, archivePath: liveCaptures.archivePath }).from(liveCaptures).where(eq(liveCaptures.status, "sealed")).all(),
  ]);
  const files = new Set(await enumerate(oldDirectory, newDirectory));
  const references: Journal["references"] = [];
  const relocateReference = async (sessionId: number, table: "sessions" | "sessionCaptureSplitJobs" | "liveCaptures", field: ReferenceField, value: string | null) => {
    if (!value) return;
    const rawPath = resolve(value);
    if (isContained(newDirectory, rawPath)) return;
    const aliasBase = isContained(lexicalOldDirectory, rawPath) ? lexicalOldDirectory : oldDirectory;
    if (await hasSymlinkDirectory(aliasBase, rawPath)) return;
    try {
      const sourceInfo = await lstat(rawPath);
      if (!sourceInfo.isFile()) return;
      const canonicalSource = await realpath(rawPath);
      if (!isContained(oldDirectory, canonicalSource) || isContained(newDirectory, canonicalSource)) return;
      if (table === "sessions" && field === "captureManifestFile") await addManifestMembers(files, oldDirectory, canonicalSource);
      references.push({ sessionId, table, field, oldPath: value, newPath: resolve(newDirectory, relative(oldDirectory, canonicalSource)) });
      files.add(canonicalSource);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      if (!isContained(lexicalOldDirectory, rawPath) || isContained(newDirectory, rawPath)) return;
      references.push({ sessionId, table, field, oldPath: value, newPath: resolve(newDirectory, relative(lexicalOldDirectory, rawPath)) });
    }
  };
  for (const row of rows) {
    await relocateReference(row.id, "sessions", "rawFile", row.rawFile);
    await relocateReference(row.id, "sessions", "captureManifestFile", row.captureManifestFile);
    await relocateReference(row.id, "sessions", "captureArchiveFile", row.captureArchiveFile);
  }
  for (const row of jobs) {
    await relocateReference(row.sessionId, "sessionCaptureSplitJobs", "sourcePath", row.sourcePath);
    await relocateReference(row.sessionId, "sessionCaptureSplitJobs", "stagingPath", row.stagingPath);
  }
  for (const row of captures) {
    await relocateReference(row.sessionId, "liveCaptures", "sourcePath", row.sourcePath);
    await relocateReference(row.sessionId, "liveCaptures", "archivePath", row.archivePath);
  }
  return { files, references };
}
async function publishEntries(journal: Journal, temporaryFiles: string[], copyRecording: typeof copyFile): Promise<void> {
  for (const entry of journal.entries) {
    if (await hasSymlinkDirectory(journal.newDirectory, entry.destination)) throw Object.assign(new Error(`Destination path contains a symbolic link: ${entry.destination}`), { code: "DESTINATION_CONFLICT" });
    await mkdir(dirname(entry.destination), { recursive: true });
    const temporary = `${entry.destination}.move-${journal.operationId}.tmp`;
    await copyRecording(entry.source, temporary, constants.COPYFILE_EXCL);
    temporaryFiles.push(temporary);
    const out = await open(temporary, "r+"); try { await out.sync(); } finally { await out.close(); }
    if (!(await holdsRecording(temporary, entry))) throw Object.assign(new Error("Copied recording verification failed"), { code: "STORAGE_IO_ERROR" });
    const stagedInfo = await lstat(temporary, { bigint: true });
    entry.publication = { dev: String(stagedInfo.dev), ino: String(stagedInfo.ino) };
    await persistJournal(journal);
    try { await link(temporary, entry.destination); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") throw Object.assign(new Error(`Destination recording already exists: ${entry.destination}`), { code: "DESTINATION_CONFLICT" });
      throw error;
    }
    await unlink(temporary);
    temporaryFiles.pop();
    entry.published = true;
    await persistJournal(journal);
    const finalFile = await open(entry.destination, "r+");
    try { await finalFile.sync(); } finally { await finalFile.close(); }
    status = { ...status, completedFiles: status.completedFiles + 1 };
  }
}
/** Deletes only files this move published and nobody changed since. */
async function removePublishedDestinations(journal: Journal): Promise<void> {
  for (const entry of journal.entries) {
    if ((!entry.published && !entry.publication) || await hasSymlinkDirectory(journal.newDirectory, entry.destination)) continue;
    try {
      const info = await lstat(entry.destination, { bigint: true });
      if (isPublishedFile(info, entry.publication) && await holdsRecording(entry.destination, entry)) await rm(entry.destination);
    } catch (cleanupError) {
      if ((cleanupError as NodeJS.ErrnoException).code !== "ENOENT") throw cleanupError;
    }
  }
}
async function executeMove(directory: string, operationId: string, hooks: Required<MoveTestHooks>): Promise<void> {
  const setting = loadSettings().recordingDirectory;
  const rawOld = resolveRecordingDirectory();
  const oldDirectory = await realpath(rawOld).catch((error) => (error as NodeJS.ErrnoException).code === "ENOENT" ? resolve(rawOld) : Promise.reject(error));
  const newDirectory = await validateDirectory(directory);
  const lexicalOldDirectory = resolve(rawOld);
  const liveCapture = await readDb.select({ sessionId: liveCaptures.sessionId }).from(liveCaptures)
    .where(sql`${liveCaptures.status} IN ('recording', 'finalizing', 'recovering')`).limit(1).get();
  if (liveCapture) throw Object.assign(new Error("Live capture storage is active or recovering"), { code: "RECORDING_ACTIVE" });
  if (oldDirectory === newDirectory) return;
  const { files, references } = await collectRelocation(oldDirectory, lexicalOldDirectory, newDirectory);
  const entries: Entry[] = [];
  for (const source of files) {
    const digest = await hashFile(source);
    entries.push({ source, destination: resolve(newDirectory, relative(oldDirectory, source)), ...digest, published: false });
  }
  const journal: Journal = { version: 1, operationId, oldDirectory, newDirectory, oldSetting: setting, entries, references };
  const releases: Array<() => void> = [];
  const sessionIds = [...new Set(references.map((reference) => reference.sessionId))].sort((a, b) => a - b);
  try {
    for (const sessionId of sessionIds) releases.push(beginSessionSourceMutation(sessionId));
    for (const sessionId of sessionIds) {
      if (await tryBeginOnlineRecordingSourceMutation(sessionId)) continue;
      if (await readOnlineRecordingSource(sessionId)) throw new SessionSourceMutationActiveError(sessionId);
    }
  } catch (error) {
    for (const release of releases.reverse()) release();
    throw error;
  }
  try {
  const temporaryFiles: string[] = [];
  let referencesTouched = false;
  try {
    await persistJournal(journal);
    status = { ...status, phase: "copying", totalFiles: entries.length, completedFiles: 0 };
    await publishEntries(journal, temporaryFiles, hooks.copyFile);
    status = { ...status, phase: "committing" };
    // Set before the update: it can fail after the database already accepted the new paths.
    referencesTouched = true;
    await updateReferences(references, "newPath");
    hooks.saveSettings({ ...loadSettings(), recordingDirectory: newDirectory });
    status = { ...status, directory: newDirectory, phase: "removing-sources" };
    await cleanupSources(journal, hooks.unlink);
  } catch (error) {
    if (resolveRecordingDirectory() === newDirectory) {
      throw Object.assign(error instanceof Error ? error : new Error(String(error)), { code: "SOURCE_CLEANUP_FAILED" });
    }
    if (referencesTouched) await updateReferences(references, "oldPath");
    for (const temporary of temporaryFiles) await rm(temporary, { force: true });
    await removePublishedDestinations(journal);
    await removeEmptyDestinationDirs(journal);
    await rm(journalPath, { force: true });
    throw error;
  }
  } finally {
    for (const release of releases.reverse()) release();
  }
}

async function removeEmptyDestinationDirs(journal: Journal): Promise<void> {
  const directories = new Set<string>();
  for (const entry of journal.entries) {
    let directory = dirname(entry.destination);
    while (directory !== journal.newDirectory && isContained(journal.newDirectory, directory)) {
      directories.add(directory);
      directory = dirname(directory);
    }
  }
  for (const directory of [...directories].sort((a, b) => b.length - a.length)) {
    if (await hasSymlinkDirectory(journal.newDirectory, resolve(directory, ".cleanup-probe"))) continue;
    try {
      if (!(await lstat(directory)).isDirectory()) continue;
      await rmdir(directory);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "ENOTDIR") throw error;
    }
  }
}
export function getRecordingDirectoryMoveStatus(): RecordingDirectoryMoveStatus { return { ...status, directory: resolveRecordingDirectory() }; }
export async function startRecordingDirectoryMove(directory: string, overrides?: MoveTestHooks): Promise<{ operationId: string; noOp?: boolean }> {
  const release = reserveRecordingStorageOperation("directory-move");
  if (active) { release(); throw Object.assign(new Error("A recording move is already active"), { code: "MOVE_ACTIVE" }); }
  active = true;
  const hooks = overrides ? { ...defaultMoveHooks, ...overrides } : defaultMoveHooks;
  let requested: string;
  let current: string;
  try {
    if (await hasPendingLayoutMigration()) throw Object.assign(new Error("Complete pending recording layout migration before moving the recording folder"), { code: "LAYOUT_MIGRATION_PENDING" });
    requested = await validateDirectory(directory);
    current = await realpath(resolveRecordingDirectory()).catch((error) => (error as NodeJS.ErrnoException).code === "ENOENT" ? resolve(resolveRecordingDirectory()) : Promise.reject(error));
    const pending = await readFile(journalPath, "utf8").then((contents) => JSON.parse(contents) as Journal).catch((error) => {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw Object.assign(new Error("Recording storage recovery is required"), { code: "RECOVERY_REQUIRED" });
    });
    if (pending && !(await isValidJournal(pending))) throw Object.assign(new Error("Recording storage recovery is required"), { code: "RECOVERY_REQUIRED" });
    if (pending && (pending.newDirectory !== requested || current !== requested)) throw Object.assign(new Error("Finish recovery for the previous destination first"), { code: "RECOVERY_REQUIRED" });
    if (pending) {
      for (const entry of pending.entries) {
        if (!(await lstat(entry.destination)).isFile()) throw new Error("Committed recording is not a regular file");
        const digest = await hashFile(entry.destination);
        if (digest.size !== entry.size || digest.sha256 !== entry.sha256) throw new Error("Committed recording verification failed");
      }
      await withSessionCaptureMaintenanceLock(() => cleanupSources(pending, hooks.unlink));
      status = { operationId: pending.operationId, state: "complete", phase: null, completedFiles: pending.entries.length, totalFiles: pending.entries.length, directory: current, code: null, error: null };
      release();
      active = false;
      return { operationId: pending.operationId, noOp: true };
    }
    if (requested === current) {
      release();
      active = false;
      return { operationId: "", noOp: true };
    }
  } catch (error) {
    release();
    active = false;
    throw error;
  }
  const operationId = randomUUID();
  let admit!: () => void;
  let rejectAdmission!: (error: unknown) => void;
  const admitted = new Promise<void>((resolveAdmission, reject) => { admit = resolveAdmission; rejectAdmission = reject; });
  void withSessionCaptureMaintenanceLock(async () => {
    try {
      if (hooks.isSessionActive()) throw Object.assign(new Error("Recording is active"), { code: "RECORDING_ACTIVE" });
      const lockedOld = await realpath(resolveRecordingDirectory()).catch((error) => (error as NodeJS.ErrnoException).code === "ENOENT" ? resolve(resolveRecordingDirectory()) : Promise.reject(error));
      if (isContained(requested, lockedOld)) throw Object.assign(new Error("Recording folders cannot contain one another"), { code: "INVALID_DIRECTORY" });
      status = { operationId, state: "moving", phase: "copying", completedFiles: 0, totalFiles: 0, directory: current, code: null, error: null };
      admit();
      try {
        await executeMove(requested, operationId, hooks);
        status = { ...status, state: "complete", phase: null, directory: resolveRecordingDirectory() };
      } catch (error) {
        const rawCode = error instanceof Error && "code" in error ? String(error.code) : "STORAGE_IO_ERROR";
        const known = ["INVALID_DIRECTORY", "DESTINATION_CONFLICT", "SOURCE_CLEANUP_FAILED", "INSUFFICIENT_SPACE", "UNSUPPORTED_FILESYSTEM"];
        status = { ...status, state: "error", phase: null, code: rawCode === "ENOSPC" ? "INSUFFICIENT_SPACE" : known.includes(rawCode) ? rawCode : "STORAGE_IO_ERROR", error: error instanceof Error ? error.message : String(error), directory: resolveRecordingDirectory() };
      }
    } catch (error) {
      rejectAdmission(error);
    } finally {
      release();
      active = false;
    }
  });
  await admitted;
  return { operationId };
}
export async function recoverRecordingDirectoryMove(): Promise<void> {
  let journal: Journal;
  try { journal = JSON.parse(await readFile(journalPath, "utf8")) as Journal; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw new Error("[RecordingStorage] Recovery required: relocation journal is invalid"); }
  if (!(await isValidJournal(journal))) throw new Error("[RecordingStorage] Recovery required: relocation journal is invalid");
  const configured = resolveRecordingDirectory();
  const selected = await realpath(configured).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(configured);
    throw error;
  });
  const oldRoot = await realpath(journal.oldDirectory).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(journal.oldDirectory);
    throw error;
  });
  const newRoot = await realpath(journal.newDirectory).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(journal.newDirectory);
    throw error;
  });
  if (oldRoot !== journal.oldDirectory || newRoot !== journal.newDirectory) throw new Error("[RecordingStorage] Recovery required: journal roots are not canonical");
  if (selected !== journal.oldDirectory && selected !== journal.newDirectory) throw new Error("[RecordingStorage] Recovery required: settings directory matches neither relocation root");
  if (selected === journal.oldDirectory) {
    try {
      await updateReferences(journal.references, "oldPath");
      for (const entry of journal.entries) {
        if (entry.published !== false || entry.publication) {
          const info = await lstat(entry.destination, { bigint: true }).catch((error) => {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw error;
          });
          if (info) {
            if (!info.isFile()) throw new Error("Published destination is not a regular file");
            if (!entry.publication || String(info.dev) === entry.publication.dev && String(info.ino) === entry.publication.ino) {
              const digest = await hashFile(entry.destination);
              if (digest.size !== entry.size || digest.sha256 !== entry.sha256) throw new Error("Published destination changed");
              await rm(entry.destination);
            }
          }
        }
        await cleanupOwnedTemporary(entry, journal.operationId, journal.newDirectory);
      }
      await removeEmptyDestinationDirs(journal);
      await rm(journalPath, { force: true });
    } catch { throw new Error("[RecordingStorage] Recovery required: rollback could not restore storage"); }
    return;
  }
  try {
    for (const entry of journal.entries) {
      if (!(await lstat(entry.destination)).isFile()) throw new Error("Destination is not a regular file");
      const digest = await hashFile(entry.destination);
      if (digest.size !== entry.size || digest.sha256 !== entry.sha256) throw new Error("Destination verification failed");
      await cleanupOwnedTemporary(entry, journal.operationId, journal.newDirectory);
    }
    await updateReferences(journal.references, "newPath");
  } catch { throw new Error("[RecordingStorage] Recovery required: committed destination verification failed"); }
  try {
    await cleanupSources(journal);
    status = { operationId: journal.operationId, state: "complete", phase: null, completedFiles: journal.entries.length, totalFiles: journal.entries.length, directory: journal.newDirectory, code: null, error: null };
  } catch (error) {
    status = { operationId: journal.operationId, state: "error", phase: null, completedFiles: journal.entries.length, totalFiles: journal.entries.length, directory: journal.newDirectory, code: "SOURCE_CLEANUP_FAILED", error: error instanceof Error ? error.message : String(error) };
  }
}
