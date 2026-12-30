import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { GameId } from "@raceiq/shared/games/ids";

const PACKAGES_DIR = join(import.meta.dirname, "../../..");

function addFolder(files: Record<string, string>, folder: string, prefix: string): void {
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    files[`${prefix}/${file.slice(folder.length + 1).replaceAll("\\", "/")}`] = readFileSync(file, "utf8");
  }
}

/** Pack files with the car and track data built into RaceIQ, for tests that change some of it. */
export function builtInCatalogFiles(gameId: GameId): Record<string, string> {
  const files: Record<string, string> = {};
  addFolder(files, join(PACKAGES_DIR, `game-${gameId}-metadata/assets/catalog`), "catalog");
  addFolder(files, join(PACKAGES_DIR, "shared/data/tracks/meta"), "catalog/shared/tracks/meta");
  return files;
}
