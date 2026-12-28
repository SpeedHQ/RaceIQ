import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
/**
 * Session file cleanup for startup and scheduled maintenance.
 *
 * Removes confirmed empty standby files.
 * Protects published references, shared sources, recovery metadata, opponent indexes, and active split attempts.
 */
import { readdir, lstat, unlink } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve, join, relative, sep, isAbsolute, basename } from "node:path";
import { readDb } from "@raceiq/db";
import { sessions, sessionCaptureSplitJobs, liveCaptures } from "@raceiq/db/schema";
import { inventoryLmuOpponentIndex } from "../lap-analysis/lmu-opponent-index";
import { reserveRecordingStorageOperation } from "./storage-activity";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { hasPendingLayoutMigration } from "./layout-migration-journal";
import { clearCaptureManifestCache, clearSessionCaptureCache, loadCaptureManifest } from "./source-loader";
const OPPONENT_INDEX_SUFFIX = ".opponent-index";

function isContained(root: string, path: string): boolean {
  const part = relative(root, path);
  return part !== "" && part !== ".." && !part.startsWith(`..${sep}`) && !isAbsolute(part);
}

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

export async function loadReferencedCapturePaths(excludeCleanupPendingForManifest?: string): Promise<Set<string>> {
  const [sessionRows, jobRows, liveRows] = await Promise.all([
    readDb.select({ id: sessions.id, gameId: sessions.gameId, rawFile: sessions.rawFile, archiveFile: sessions.captureArchiveFile, manifestFile: sessions.captureManifestFile }).from(sessions).all(),
    readDb.select({ sessionId: sessionCaptureSplitJobs.sessionId, sourcePath: sessionCaptureSplitJobs.sourcePath, stagingPath: sessionCaptureSplitJobs.stagingPath })
      .from(sessionCaptureSplitJobs).all(),
    readDb.select({ sourcePath: liveCaptures.sourcePath, archivePath: liveCaptures.archivePath, status: liveCaptures.status, committedArchiveLength: liveCaptures.committedArchiveLength })
      .from(liveCaptures).all(),
  ]);
  const referenced = new Set<string>();
  const opponentIndexSources = new Set<string>();
  const lmuSessionIds = new Set(sessionRows.filter((row) => row.gameId === "lmu").map((row) => row.id));
  for (const row of sessionRows) {
    if (row.rawFile) referenced.add(resolve(row.rawFile));
    if (row.archiveFile) referenced.add(resolve(row.archiveFile));
    if (row.manifestFile) referenced.add(resolve(row.manifestFile));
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

/**
 * Enumerate capture files in game subdirectories.
 * Shared with compression so both maintenance paths apply the same directory
 * and extension rules.
 */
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

const uuid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const directDirectory = new RegExp(`^\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z-${uuid}$`, "i");
const directPart = new RegExp(`^${uuid}\\.bin(?:\\.${uuid}\\.gz\\.tmp)?$`, "i");

async function listBundleFiles(): Promise<string[]> {
  const root = resolveRecordingDirectory();
  const files: string[] = [];
  const games = await readdir(root, { withFileTypes: true }).catch(() => []);
  const attemptName = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-[1-9][0-9]*-[0-9a-f]{64}(?:\.staging)?$/i;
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

type OrphanRetentionReason = "recovery metadata" | "nonempty recording" | "unconfirmed standby" | "inspection failed";

async function hasDirectCaptureMetadata(directory: string): Promise<boolean> {
  // Directory entries suffice even when the contents cannot be read or parsed.
  const entries = await readdir(directory);
  return entries.some((entry) => {
    const name = entry.toLowerCase();
    return name.startsWith("capture-manifest.json") || name === "capture-failure.json";
  });
}

export async function cleanupOrphanSessionFiles(
  sessionActive: () => boolean = () => false,
  reportRetained?: (summary: Map<OrphanRetentionReason, { count: number; bytes: number; examples: string[] }>) => void,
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

      const referenced = await loadReferencedCapturePaths();
      const captureFiles = new Set([...await listSessionCaptureFiles(), ...await listBundleFiles()]);
      const retained = new Map<OrphanRetentionReason, { count: number; bytes: number; examples: string[] }>();
      const preserve = (reason: OrphanRetentionReason, filePath: string, bytes: number) => {
        const summary = retained.get(reason) ?? { count: 0, bytes: 0, examples: [] };
        summary.count++;
        summary.bytes += bytes;
        if (summary.examples.length < 3) summary.examples.push(relative(sessionsDir, filePath));
        retained.set(reason, summary);
      };
      let removed = 0;
      for (const filePath of captureFiles) {
        if (sessionActive()) break;
        const directory = dirname(filePath);
        if (referenced.has(resolve(filePath)) || referenced.has(resolve(directory)) ||
            referenced.has(resolve(directory, "capture-manifest.json"))) continue;

        let size = 0;
        try {
          const info = await lstat(filePath);
          if (!info.isFile()) continue;
          size = info.size;
          const direct = directDirectory.test(basename(directory));
          if (direct && await hasDirectCaptureMetadata(directory)) {
            preserve("recovery metadata", filePath, size);
            continue;
          }
          if (size !== 0 || !direct || !directPart.test(basename(filePath))) {
            preserve(size !== 0 ? "nonempty recording" : "unconfirmed standby", filePath, size);
            continue;
          }
          const current = await lstat(filePath);
          if (sessionActive()) break;
          if (!current.isFile() || current.size !== 0 || current.ino !== info.ino || current.dev !== info.dev) {
            preserve("inspection failed", filePath, current.size);
            continue;
          }
          const currentReferences = await loadReferencedCapturePaths();
          if (sessionActive()) break;
          if (currentReferences.has(resolve(filePath)) || currentReferences.has(resolve(directory)) ||
              currentReferences.has(resolve(directory, "capture-manifest.json"))) continue;
          await unlink(filePath);
          clearSessionCaptureCache(filePath);
          removed++;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") preserve("inspection failed", filePath, size);
        }
      }
      if (removed > 0) clearCaptureManifestCache();
      reportRetained?.(retained);
      return removed;
    });
  } finally {
    releaseStorage();
  }
}
