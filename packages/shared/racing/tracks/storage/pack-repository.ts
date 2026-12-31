import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gameAssetsDir, gameCatalogDir, SHARED_DIR } from "../../../platform/runtime/data-paths";

export const PACK_REPOSITORY_REQUIRED = "Car and track data is edited in the pack repository: clone https://github.com/SpeedHQ/raceiq-game-packs and set RACEIQ_GAME_PACKS_DIR to the clone";

/** Where the clone of the pack repository is. Read on use, because tests and scripts set it. */
function packRepositoryDir(): string {
  const dir = process.env.RACEIQ_GAME_PACKS_DIR;
  if (!dir) throw new Error(PACK_REPOSITORY_REQUIRED);
  return resolve(dir);
}

type PackRepositoryFile =
  | { kind: "facts"; slug: string }
  | { kind: "geometry"; slug: string; gameId: string }
  /** A list or corner file below `<gameId>/`. */
  | { kind: "catalog"; gameId: string; path: string }
  /** A picture or track map below `<gameId>/`. */
  | { kind: "asset"; gameId: string; path: string }
  /** `verified.json` or `detect-hints.json`. */
  | { kind: "curation"; name: string };

function paths(file: PackRepositoryFile): { inRepository: string; pulled: string } {
  switch (file.kind) {
    case "facts": return shared(join("meta", `${file.slug}.json`));
    case "curation": return shared(file.name);
    case "geometry": return catalog(file.gameId, join("tracks", `${file.slug}-segments.json`));
    case "catalog": return catalog(file.gameId, file.path);
    case "asset": return asset(file.gameId, file.path);
  }
}

const shared = (path: string) => ({ inRepository: join("shared", "tracks", path), pulled: resolve(SHARED_DIR, "tracks", path) });
const catalog = (gameId: string, path: string) => ({ inRepository: join(gameId, path), pulled: resolve(gameCatalogDir(gameId), path) });
const asset = (gameId: string, path: string) => ({ inRepository: join(gameId, path), pulled: resolve(gameAssetsDir(gameId), path) });

/** Where `savePackRepositoryFile` writes. Throws when no clone is set, so scripts call it before a long download. */
export function packRepositoryPath(file: PackRepositoryFile): string {
  return join(packRepositoryDir(), paths(file).inRepository);
}

function replaceFile(path: string, content: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  // Pulled files are hardlinks into a cache that every worktree shares, so the link is removed instead of written through.
  rmSync(path, { force: true });
  writeFileSync(path, content);
}

/** Saves a curated file in the clone, and in this checkout so the next run already uses it. Returns the path in the clone. */
export function savePackRepositoryFile(file: PackRepositoryFile, content: string | Uint8Array): string {
  const target = packRepositoryPath(file);
  replaceFile(target, content);
  replaceFile(paths(file).pulled, content);
  return target;
}
