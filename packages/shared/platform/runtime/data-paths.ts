import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const sourceDir = dirname(fileURLToPath(import.meta.url));

/** True when running inside a compiled Bun binary. */
export const IS_COMPILED = sourceDir.startsWith("/$bunfs") || sourceDir.includes("~BUN");

/** Read-only bundled CSV/JSON root. */
export const SHARED_DIR = IS_COMPILED
  ? resolve(dirname(process.execPath), "data")
  : resolve(sourceDir, "..", "..", "data");

/** The built-in car and track data. Read through `activeCatalogDir`, which prefers an installed pack's. */
export function gameCatalogDir(gameId: string): string {
  return IS_COMPILED
    ? resolve(gameAssetsDir(gameId), "catalog")
    : resolve(sourceDir, "..", "..", "..", `game-${gameId}-metadata`, "assets", "catalog");
}

/** Read-only game-owned assets, separate from metadata source catalogs. */
export function gameAssetsDir(gameId: string): string {
  return IS_COMPILED
    ? resolve(dirname(process.execPath), "data", "games", gameId)
    : resolve(sourceDir, "..", "..", "..", `game-${gameId}`, "assets");
}

/** Writable extracted/recorded/generated track root. */
export const USER_TRACKS_DIR = IS_COMPILED
  ? join(process.env.APPDATA ?? homedir(), "RaceIQ", "userdata")
  : resolve(process.env.DATA_DIR ?? resolve(sourceDir, "..", "..", "..", "..", "data"), "userdata");
/** Downloaded per-game asset packs, below the same folder as the database and settings. */
export const ASSET_PACKS_DIR = process.env.DATA_DIR
  ? resolve(process.env.DATA_DIR, "asset-packs")
  : IS_COMPILED
    ? join(process.env.APPDATA ?? homedir(), "RaceIQ", "asset-packs")
    : resolve(sourceDir, "..", "..", "..", "..", "data", "asset-packs");
/** Live-engineer downloads: per-user app data when installed, a dev cache shared by every worktree otherwise. */
export const LIVE_ENGINEER_SHARED_DIR = process.env.RACEIQ_LIVE_ENGINEER_DIR
  ?? (IS_COMPILED
    ? join(process.env.LOCALAPPDATA ?? process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "RaceIQ", "live-engineer")
    : join(tmpdir(), "raceiq-dev-cache", "live-engineer"));
/** Installed voice packs. */
export const USER_VOICE_PACKS_DIR = join(LIVE_ENGINEER_SHARED_DIR, "voice-packs");
/** Installed Pocket TTS engine releases, one subdirectory per version. */
export const USER_POCKET_TTS_DIR = join(LIVE_ENGINEER_SHARED_DIR, "pocket-tts");
