import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
/**
 * Session file cleanup for startup and scheduled maintenance.
 *
 * Removes tiny `.bin` captures and orphaned `.bin`, `.bin.gz`, `.motec.zip`,
 * and cloud-import setup attachments not referenced by session rows.
 * Removes unreferenced recording files and controlled legacy/indexed bundle artifacts.
 * Protects published references, shared sources, failed recordings that can be recovered, and active split attempts.
 */
import { readdir, lstat, unlink, rm, rmdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, relative, resolve, join, sep } from "node:path";
import { flushDatabaseToDisk, readDb } from "@raceiq/db";
import { sessions, sessionCaptureSplitJobs, liveCaptures } from "@raceiq/db/schema";
import { inventoryLmuOpponentIndex } from "../lap-analysis/lmu-opponent-index";
import { invalidateLmuOpponentIndexUnderFence } from "./lmu-opponent-index-runtime";
import { hasCaptureFailure } from "./capture-failure";
import { reserveRecordingStorageOperation } from "./storage-activity";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { hasPendingLayoutMigration, inside as isContained } from "./layout-migration-journal";
import { CapturePathSet, openRecordings } from "./open-recordings";
import { gamesWithIncompleteBundles } from "./recording-integrity";
import { clearCaptureManifestCache, clearSessionCaptureCache, loadCaptureManifest } from "./source-loader";
const OPPONENT_INDEX_SUFFIX = ".opponent-index";

async function addOpponentIndexReferences(referenced: Set<string>, sourcePath: string): Promise<void> {
  const root = resolve(`${sourcePath}${OPPONENT_INDEX_SUFFIX}`);
  referenced.add(root);
  const inventory = await inventoryLmuOpponentIndex(root);
  for (const artifact of inventory.artifacts) {
    const path = resolve(artifact.path);
    if (!isContained(root, path)) continue;
    referenced.add(path);
    let directory = dirname(path);
    while (directory !== root && isContained(root, directory)) {
      referenced.add(directory);
      directory = dirname(directory);
    }
  }
}

async function listOpponentIndexRoots(root: string): Promise<string[]> {
  const found: string[] = [];
  async function visit(directory: string): Promise<void> {
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const path = resolve(directory, entry.name);
      if (entry.name.endsWith(OPPONENT_INDEX_SUFFIX)) found.push(path);
      else await visit(path);
    }
  }
  await visit(root);
  return found;
}

async function cleanupOrphanOpponentIndexes(root: string, referenced: Set<string>): Promise<number> {
  let removed = 0;
  for (const indexRoot of await listOpponentIndexRoots(root)) {
    const info = await lstat(indexRoot).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!info?.isDirectory() || info.isSymbolicLink()) continue;
    if (referenced.has(resolve(indexRoot))) continue;
    const inventory = await inventoryLmuOpponentIndex(indexRoot);
    await invalidateLmuOpponentIndexUnderFence(indexRoot.slice(0, -OPPONENT_INDEX_SUFFIX.length));
    await rm(indexRoot, { recursive: true, force: true });
    removed += inventory.artifacts.length;
  }
  return removed;
}

const BUNDLE_DIRECTORY = /^(?:session-\d+|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}-\d+-[0-9a-f]{64}(?:\.staging)?|\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?:\.staging)?)$/i;

/** Removes the recording directories that deleting these files left empty. */
export async function removeEmptyBundles(files: readonly string[]): Promise<void> {
  for (const directory of new Set(files.map((path) => dirname(path)))) {
    for (let current = directory; BUNDLE_DIRECTORY.test(basename(current)); current = dirname(current)) {
      if (!await rmdir(current).then(() => true, () => false)) break;
    }
  }
}

export async function loadReferencedCapturePaths(excludeCleanupPendingForManifest?: string): Promise<Set<string>> {
  const [sessionRows, jobRows, liveRows] = await Promise.all([
    readDb.select({ id: sessions.id, gameId: sessions.gameId, rawFile: sessions.rawFile, archiveFile: sessions.captureArchiveFile, manifestFile: sessions.captureManifestFile, setupPath: sessions.cloudImportSetupPath }).from(sessions).all(),
    readDb.select({ sessionId: sessionCaptureSplitJobs.sessionId, sourcePath: sessionCaptureSplitJobs.sourcePath, stagingPath: sessionCaptureSplitJobs.stagingPath })
      .from(sessionCaptureSplitJobs).all(),
    readDb.select({ sourcePath: liveCaptures.sourcePath, archivePath: liveCaptures.archivePath, status: liveCaptures.status, committedArchiveLength: liveCaptures.committedArchiveLength })
      .from(liveCaptures).all(),
  ]);
  const referenced = new CapturePathSet(openRecordings());
  const opponentIndexSources = new Set<string>();
  const lmuSessionIds = new Set(sessionRows.filter((row) => row.gameId === "lmu").map((row) => row.id));
  for (const row of sessionRows) {
    if (row.rawFile) referenced.add(resolve(row.rawFile));
    if (row.archiveFile) referenced.add(resolve(row.archiveFile));
    if (row.manifestFile) referenced.add(resolve(row.manifestFile));
    if (row.setupPath) referenced.add(resolve(row.setupPath));
    if (row.manifestFile) referenced.add(resolve(`${row.manifestFile}.recovery`));
    if (row.rawFile?.endsWith("capture-manifest.json")) referenced.add(resolve(`${row.rawFile}.recovery`));
    if (row.gameId === "lmu") {
      for (const path of [row.rawFile, row.manifestFile, row.archiveFile]) {
        if (path) opponentIndexSources.add(resolve(path));
      }
    }
  }
  for (const row of jobRows) {
    referenced.add(resolve(row.sourcePath));
    if (row.stagingPath) referenced.add(resolve(row.stagingPath));
    if (lmuSessionIds.has(row.sessionId)) opponentIndexSources.add(resolve(row.sourcePath));
  }
  const rawManifestPaths = sessionRows.flatMap((row) => row.rawFile?.endsWith("capture-manifest.json") ? [row.rawFile] : []);
  const manifestPaths = [...new Set(sessionRows.flatMap((row) => row.manifestFile ? [row.manifestFile] : []).concat(rawManifestPaths))];
  for (const manifestPath of manifestPaths) {
    try {
      const manifest = await loadCaptureManifest(manifestPath);
      if ("archiveFile" in manifest) referenced.add(resolve(dirname(manifestPath), manifest.archiveFile));
      else {
        for (const chunk of manifest.chunks) referenced.add(resolve(dirname(manifestPath), chunk.path));
        if (manifest.opponentCompanion && manifest.opponentRetention !== "removed" && manifest.opponentRetention !== "not-recorded") {
          referenced.add(resolve(dirname(manifestPath), manifest.opponentCompanion.file));
        }
        if (resolve(manifestPath) !== excludeCleanupPendingForManifest) {
          for (const path of manifest.cleanupPending ?? []) referenced.add(resolve(dirname(manifestPath), path));
        }
      }
    } catch {
      // Preserve unknown members of a broken published manifest for recovery.
      referenced.add(resolve(dirname(manifestPath)));
    }
  }
  for (const row of liveRows) {
    if (row.status === "sealed" || (row.status === "failed" && row.committedArchiveLength === 0)) continue;
    const source = resolve(row.sourcePath);
    const archive = resolve(row.archivePath);
    referenced.add(source);
    referenced.add(archive);
    referenced.add(dirname(source));
    referenced.add(dirname(archive));
    opponentIndexSources.add(source);
    opponentIndexSources.add(archive);
  }
  for (const sourcePath of opponentIndexSources) await addOpponentIndexReferences(referenced, sourcePath);
  return referenced;
}

const CLOUD_SETUP_FILE = /^cloud-[0-9a-f-]{36}\.setup$/;

async function addOwnershipSetupFiles(files: string[], ownershipDirectory: string): Promise<void> {
  for (const file of await readdir(ownershipDirectory, { withFileTypes: true }).catch(() => [])) {
    if (file.isFile() && CLOUD_SETUP_FILE.test(file.name)) files.push(join(ownershipDirectory, file.name));
  }
}

/**
 * Enumerate capture files in game subdirectories.
 * Shared with compression so both maintenance paths apply the same directory
 * and extension rules.
 */
async function listCloudSetupFiles(): Promise<string[]> {
  const root = resolveRecordingDirectory();
  const files: string[] = [];
  for (const game of await readdir(root, { withFileTypes: true }).catch(() => [])) {
    if (!game.isDirectory()) continue;
    const directory = join(root, game.name);
    for (const entry of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
      if (entry.isFile() && CLOUD_SETUP_FILE.test(entry.name)) files.push(join(directory, entry.name));
      else if (entry.isDirectory() && (entry.name === "own" || entry.name === "others")) {
        await addOwnershipSetupFiles(files, join(directory, entry.name));
      }
    }
  }
  return files;
}
export async function listSessionCaptureFiles(): Promise<string[]> {
  const sessionsDir = resolveRecordingDirectory();
  const captureFiles: string[] = [];
  let games;
  try {
    games = await readdir(sessionsDir, { withFileTypes: true });
  } catch {
    return captureFiles;
  }
  for (const game of games) {
    if (!game.isDirectory() || game.name === "own" || game.name === "others") continue;
    const gamePath = join(sessionsDir, game.name);
    let entries;
    try {
      entries = await readdir(gamePath, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isFile() && (entry.name.endsWith(".bin") || entry.name.endsWith(".bin.gz") || entry.name.endsWith(".motec.zip") || entry.name === "capture-manifest.json.recovery")) {
        captureFiles.push(join(gamePath, entry.name));
      } else if (entry.isDirectory() && (entry.name === "own" || entry.name === "others")) {
        const ownershipPath = join(gamePath, entry.name);
        let captures;
        try {
          captures = await readdir(ownershipPath, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const file of captures) {
          if (file.isFile() && (file.name.endsWith(".bin") || file.name.endsWith(".bin.gz") || file.name.endsWith(".motec.zip") || file.name === "capture-manifest.json.recovery")) {
            captureFiles.push(join(ownershipPath, file.name));
          }
        }
      }
    }
  }
  return captureFiles;
}

async function listBundleFiles(): Promise<string[]> {
  const root = resolveRecordingDirectory();
  const files: string[] = [];
  const games = await readdir(root, { withFileTypes: true }).catch(() => []);
  const attemptName = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[1-9][0-9]*-[0-9a-f]{64}(?:\.staging)?$/i;
  const uuid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
  const directDirectory = new RegExp(`^\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z-${uuid}(?:\\.staging)?$`, "i");
  const directPart = new RegExp(`^(?:${uuid}\\.bin(?:\\.${uuid}\\.(?:gz|zst)\\.tmp)?|capture-manifest\\.json(?:\\.recovery)?\\.tmp-${uuid})$`, "i");
  for (const game of games) {
    if (!game.isDirectory()) continue;
    const gamePath = join(root, game.name);
    const gameEntries = await readdir(gamePath, { withFileTypes: true }).catch(() => []);
    const locations = [gamePath, ...gameEntries
      .filter((entry) => entry.isDirectory() && (entry.name === "own" || entry.name === "others"))
      .map((entry) => join(gamePath, entry.name))];
    for (const location of locations) {
      const entries = location === gamePath ? gameEntries : await readdir(location, { withFileTypes: true }).catch(() => []);
      for (const session of entries) {
        if (session.isDirectory() && directDirectory.test(session.name)) {
          const directory = join(location, session.name);
          for (const file of await readdir(directory, { withFileTypes: true }).catch(() => [])) {
            if (file.isFile() && (file.name === "capture-manifest.json" || file.name === "capture-manifest.json.recovery" || directPart.test(file.name))) {
              files.push(join(directory, file.name));
            }
          }
          continue;
        }
        if (!session.isDirectory() || !/^session-[0-9]+$/.test(session.name)) continue;
        const sessionPath = join(location, session.name);
        for (const attempt of await readdir(sessionPath, { withFileTypes: true }).catch(() => [])) {
          if (!attempt.isDirectory() || !attemptName.test(attempt.name)) continue;
          const attemptPath = join(sessionPath, attempt.name);
          for (const file of await readdir(attemptPath, { withFileTypes: true }).catch(() => [])) {
            if (file.isFile() && (file.name === "manifest.json" || file.name === "capture.bin.gz" ||
                /^[0-9]{6,}-(?:lap-[0-9]+|aux)\.bin(?:\.gz)?$/.test(file.name))) {
              files.push(join(attemptPath, file.name));
            }
          }
        }
      }
    }
  }
  return files;
}

/** A recording pass that was cut off before its first write leaves a folder without files. */
async function removeEmptyStaging(root: string): Promise<void> {
  for (const game of await readdir(root).catch(() => [])) {
    for (const ownership of ["own", "others"]) {
      const parent = join(root, game, ownership);
      const staging = (await readdir(parent).catch(() => [])).filter((name) => name.endsWith(".staging"));
      await removeEmptyBundles(staging.map((name) => join(parent, name, "capture-manifest.json")));
    }
  }
}

function isReferenced(referenced: ReadonlySet<string>, path: string): boolean {
  const directory = dirname(path);
  // An active or interrupted direct capture can contain an unpublished file.
  return referenced.has(path) || referenced.has(directory) || referenced.has(join(directory, "capture-manifest.json"));
}

/**
 * The listed files that can be deleted. The database is on disk and read again after that, so a file that a session
 * started to use since, or could return to after a power cut, is not among them.
 */
async function removableFiles(files: readonly string[], sessionsDir: string): Promise<string[]> {
  const referenced = await loadReferencedCapturePaths();
  const candidates = files.filter((path) => !isReferenced(referenced, path));
  // After a power cut the database could otherwise point to these files again.
  if (candidates.length === 0 || !await flushDatabaseToDisk()) return [];
  const current = await loadReferencedCapturePaths();
  const gameOf = (path: string): string => relative(sessionsDir, path).split(sep, 1)[0]!;
  const incomplete = await gamesWithIncompleteBundles(new Set(candidates.map(gameOf)));
  if (incomplete.size > 0) {
    console.warn(`[Cleanup] Unused recordings of ${[...incomplete].join(", ")} are kept, because lap files of a session are missing`);
  }
  return candidates.filter((path) => !isReferenced(current, path) && !incomplete.has(gameOf(path)));
}

export async function cleanupOrphanSessionFiles(
  sessionActive: () => boolean = () => false,
): Promise<number> {
  if (sessionActive()) {
    console.log("[Cleanup] Session active — skipping orphan sweep");
    return 0;
  }
  const releaseStorage = reserveRecordingStorageOperation("opponent-index");
  try {
    return await withSessionCaptureMaintenanceLock(async () => {
    if (sessionActive()) {
      console.log("[Cleanup] Session active — skipping orphan sweep");
      return 0;
    }
    if (await hasPendingLayoutMigration()) {
      console.log("[Cleanup] Layout migration pending — skipping orphan sweep");
      return 0;
    }
    const sessionsDir = resolveRecordingDirectory();
    if (!existsSync(sessionsDir)) return 0;

    const captureFiles = [...await listSessionCaptureFiles(), ...await listBundleFiles(), ...await listCloudSetupFiles()];
    let removed = 0;
    for (const filePath of await removableFiles(captureFiles, sessionsDir)) {
      if (sessionActive()) break;
      try {
        const info = await lstat(filePath);
        if (!info.isFile()) continue;
        if (hasCaptureFailure(filePath)) continue;
        await unlink(filePath);
        clearSessionCaptureCache(filePath);
        await removeEmptyBundles([filePath]);
        removed++;
      } catch {
        // Skip unreadable / concurrently-removed entries
      }
    }
    if (!sessionActive()) {
      await removeEmptyStaging(sessionsDir);
      removed += await cleanupOrphanOpponentIndexes(sessionsDir, await loadReferencedCapturePaths());
    }
    if (removed > 0) clearCaptureManifestCache();
    return removed;
    });
  } finally {
    releaseStorage();
  }
}
