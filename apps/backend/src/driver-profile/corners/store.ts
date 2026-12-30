import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import type { GameId } from "@raceiq/shared/games/ids";

/** Raise when the exported columns or their meaning change; older folders are deleted at the next build. */
export const CORNER_SCHEMA_VERSION = 1;
const STORE_FOLDER = `corners-v${CORNER_SCHEMA_VERSION}`;
const TEMPORARY = ".tmp";

/** Identifies one export: the same content always has the same file name. */
export interface CornerExportKey {
  readonly gameId: GameId;
  readonly sessionId: number;
  readonly trackId: string;
  readonly fingerprint: string;
}

const analyticsFolder = () => join(resolveDataDir(), "analytics");
export const cornerStoreRoot = () => join(analyticsFolder(), STORE_FOLDER);
const gameFolder = (gameId: GameId) => join(cornerStoreRoot(), `game=${gameId}`);

/** A track id as one path segment that Windows accepts. Never decoded: the real id comes from SQLite. */
export function encodeTrackId(trackId: string): string {
  const encoded = encodeURIComponent(trackId).replaceAll("*", "%2A").replace(/\.$/, "%2E");
  return /^(?:|\..*|(?:con|prn|aux|nul|com\d|lpt\d)(?:\..*)?)$/i.test(encoded) ? `_${encoded}` : encoded;
}

function sessionFolder({ gameId, trackId, sessionId }: CornerExportKey): string {
  return join(gameFolder(gameId), `track=${encodeTrackId(trackId)}`, `session=${sessionId}`);
}

async function entries(folder: string) {
  return readdir(folder, { withFileTypes: true }).catch(() => []);
}

const subfolders = async (folder: string) => (await entries(folder)).map(({ name }) => join(folder, name));

/** The finished export for exactly this content; `path` is null for a session without usable telemetry. */
export async function findCornerExport(key: CornerExportKey): Promise<{ path: string | null } | null> {
  const folder = sessionFolder(key);
  const names = new Set((await entries(folder)).filter((entry) => entry.isFile()).map(({ name }) => name));
  if (names.has(`${key.fingerprint}.parquet`)) return { path: join(folder, `${key.fingerprint}.parquet`) };
  return names.has(`${key.fingerprint}.empty`) ? { path: null } : null;
}

/** Creates the session folder and names a file in it that readers ignore. */
export async function temporaryCornerExport(key: CornerExportKey): Promise<string> {
  const folder = sessionFolder(key);
  await mkdir(folder, { recursive: true });
  return join(folder, `${key.fingerprint}.${randomUUID()}${TEMPORARY}`);
}

export const writeEmptyCornerExport = (path: string) => writeFile(path, "");

/** Makes a complete temporary file the session's only export. */
export async function publishCornerExport(key: CornerExportKey, temporary: string, kind: "parquet" | "empty"): Promise<void> {
  const folder = dirname(temporary);
  const name = `${key.fingerprint}.${kind}`;
  await rename(temporary, join(folder, name));
  await removeAll((await entries(folder)).filter((entry) => entry.name !== name).map((entry) => join(folder, entry.name)));
}

export async function removeCornerExport(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

/** Leftovers are never read, so one that cannot be deleted now waits for the next build. */
async function removeAll(paths: readonly string[]): Promise<void> {
  await Promise.allSettled(paths.map(removeCornerExport));
}

/** Deletes other schema versions, and this game's temporary files and exports of sessions that no longer qualify. */
export async function pruneCornerStore(gameId: GameId, sessions: readonly CornerExportKey[]): Promise<void> {
  const obsolete = (await entries(analyticsFolder())).filter(({ name }) => /^corners-v\d+$/.test(name) && name !== STORE_FOLDER)
    .map(({ name }) => join(analyticsFolder(), name));
  // Windows and macOS merge folder names that differ only in case.
  const kept = new Set(sessions.map((session) => sessionFolder(session).toLowerCase()));
  for (const track of await subfolders(gameFolder(gameId))) {
    for (const folder of await subfolders(track)) {
      if (kept.has(folder.toLowerCase())) obsolete.push(...(await entries(folder)).filter(({ name }) => name.endsWith(TEMPORARY)).map(({ name }) => join(folder, name)));
      else obsolete.push(folder);
    }
  }
  await removeAll(obsolete);
}
