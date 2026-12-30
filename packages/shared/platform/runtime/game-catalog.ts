/**
 * Which copy of a game's car and track data this run uses: the installed pack's, or the one built
 * into RaceIQ. The first access decides for every game and the answer never changes while RaceIQ
 * runs, so a pack installed during a session cannot move its corners.
 */
import { parseCsvLine } from "../../core/csv";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { getEnvironmentData, setEnvironmentData } from "node:worker_threads";
import { KNOWN_GAME_IDS, type GameId } from "../../games/ids";
import { checkGameCatalog, type CatalogFiles } from "../../racing/catalog/check";
import { gamePackRoot } from "./asset-packs";
import { gameCatalogDir, SHARED_DIR } from "./data-paths";

/** Worker threads get the choice of the thread that starts them under this key. */
const CHOICE_KEY = "raceiq.installed-game-catalogs";

/** Pack folders whose data is in use; every other game uses the built-in copy. */
type InstalledCatalogs = Partial<Record<string, string>>;

let installed: InstalledCatalogs | undefined;

function folderFiles(root: string): CatalogFiles {
  return {
    read(path) {
      try {
        return readFileSync(join(root, path), "utf8");
      } catch {
        return null;
      }
    },
    list(folder) {
      try {
        return readdirSync(join(root, folder), { withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => entry.name);
      } catch {
        return [];
      }
    },
  };
}

function usablePack(gameId: GameId): string | null {
  const root = gamePackRoot(gameId);
  if (!root || !existsSync(join(root, "catalog"))) return null;
  const [problem, ...others] = checkGameCatalog(gameId, folderFiles(join(root, "catalog")));
  if (!problem) return root;
  const more = others.length > 0 ? ` (and ${others.length} more)` : "";
  console.error(`[Game data] ${gameId} uses the built-in cars and tracks, because pack ${basename(root)} has unusable data: catalog/${problem.file} ${problem.reason}${more}`);
  return null;
}

function installedCatalogs(): InstalledCatalogs {
  installed ??= getEnvironmentData(CHOICE_KEY) as InstalledCatalogs | undefined;
  if (!installed) {
    installed = {};
    for (const gameId of KNOWN_GAME_IDS) {
      const root = usablePack(gameId);
      if (root) installed[gameId] = root;
    }
    setEnvironmentData(CHOICE_KEY, installed);
  }
  return installed;
}

/** Decides now, before any worker thread starts. */
export function chooseGameCatalogs(): void {
  installedCatalogs();
}

function installedCatalogDir(gameId: string): string | null {
  const root = installedCatalogs()[gameId];
  return root ? join(root, "catalog") : null;
}

/** The folder with the car and track data in use for a game. */
export function activeCatalogDir(gameId: string): string {
  return installedCatalogDir(gameId) ?? gameCatalogDir(gameId);
}

/** Reads one file of the car and track data in use. Call it once at start and keep the parsed result. */
export function readCatalogText(gameId: GameId, path: string): string {
  return readFileSync(resolve(activeCatalogDir(gameId), path), "utf8");
}

/** The rows of a catalog CSV, split into fields. Includes the header row. */
export function readCatalogRows(gameId: GameId, path: string): string[][] {
  return readCatalogText(gameId, path).split(/\r?\n/).filter((line) => line.trim()).map(parseCsvLine);
}

export function readCatalogJson<Data>(gameId: GameId, path: string): Data {
  return JSON.parse(readCatalogText(gameId, path)) as Data;
}

/** The pack version the data in use came from; null for the built-in copy. */
export function activeCatalogVersion(gameId: string): string | null {
  const root = installedCatalogs()[gameId];
  return root ? basename(root) : null;
}

/** The track files `gameId` uses from another game. A pack carries its own copy, so versions never mix. */
export function borrowedTracksDir(gameId: string, owner: string): string {
  const dir = installedCatalogDir(gameId);
  return dir ? join(dir, "borrowed", owner, "tracks") : resolve(gameCatalogDir(owner), "tracks");
}

/**
 * The folder with `meta/` and `guides/` for a track. An installed pack only carries the tracks its
 * game uses, so any other track, and a caller without a game, uses the built-in files.
 */
export function sharedTracksDir(slug: string, gameId?: string): string {
  const dir = gameId ? installedCatalogDir(gameId) : null;
  if (dir) {
    const shared = join(dir, "shared", "tracks");
    if (["meta", "guides"].some((kind) => existsSync(join(shared, kind, `${slug}.json`)))) return shared;
  }
  return resolve(SHARED_DIR, "tracks");
}
