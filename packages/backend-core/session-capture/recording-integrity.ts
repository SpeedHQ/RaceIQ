import { stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { isNotNull, or } from "drizzle-orm";
import { readClient, readDb } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { storedFileHasDecodedLength } from "@raceiq/capture-formats/session/stored-file";
import { loadCaptureManifest } from "./source-loader";

const MANIFEST_FILE = /manifest\.json$/;

async function bundleIsWhole(manifestPath: string): Promise<boolean> {
  try {
    const manifest = await loadCaptureManifest(manifestPath);
    // Loading the manifest of an archive also opens the archive.
    if ("archiveFile" in manifest) return true;
    for (const { path, byteLength } of manifest.chunks) {
      if (!await storedFileHasDecodedLength(resolve(dirname(manifestPath), path), byteLength)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function recordingIsWhole(rawFile: string | null, manifestFile: string | null): Promise<boolean> {
  const manifests = new Set([rawFile, manifestFile].filter((path) => path !== null && MANIFEST_FILE.test(path)) as string[]);
  for (const manifest of manifests) if (!await bundleIsWhole(manifest)) return false;
  if (rawFile === null || manifests.has(rawFile)) return true;
  return await stat(rawFile).then((info) => info.isFile() && info.size > 0, () => false);
}

/** True when every file the session needs is there with its full length, or when the session no longer exists. */
export async function sessionHasWholeRecording(sessionId: number): Promise<boolean> {
  const row = (await readClient.execute({ sql: "SELECT raw_file, capture_manifest_file FROM sessions WHERE id=?", args: [sessionId] })).rows[0];
  return !row || recordingIsWhole(row.raw_file as string | null, row.capture_manifest_file as string | null);
}

/** Those of the given games with a session whose lap files are gone. Unused files may be all that is left of it. */
export async function gamesWithIncompleteBundles(gameIds: ReadonlySet<string>): Promise<Set<string>> {
  const rows = await readDb.select({ gameId: sessions.gameId, rawFile: sessions.rawFile, manifestFile: sessions.captureManifestFile })
    .from(sessions).where(or(isNotNull(sessions.captureManifestFile), isNotNull(sessions.rawFile))).all();
  const games = new Set<string>();
  for (const { gameId, rawFile, manifestFile } of rows) {
    const manifest = manifestFile ?? (rawFile && MANIFEST_FILE.test(rawFile) ? rawFile : null);
    if (manifest && gameIds.has(gameId) && !games.has(gameId) && !await bundleIsWhole(manifest)) games.add(gameId);
  }
  return games;
}
