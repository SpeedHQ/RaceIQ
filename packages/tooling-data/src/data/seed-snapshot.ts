import { existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { restoreSeededDatabase, snapshotSeededDatabase } from "@raceiq/e2e-support/server/seeded-database";
import { DEFAULT_GAMES, type SeedOptions } from "@raceiq/test-support/data/seed-db-options";
import { seedInputKey } from "./seed-fixture-key";

const root = resolve(import.meta.dir, "../../../..");
const cacheDir = join(root, "node_modules", ".cache", "raceiq-db-seed");
const completeMarker = ".complete";
// Switching between two branches should not re-import each time; captures are hardlinked, so a snapshot costs little disk.
const keptSnapshots = 2;

const removeDirectory = (path: string): void => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

export interface SeedSnapshot {
  /** Places the cached seed in the data directory; false when none is usable and the fixtures must be imported. */
  restore(): boolean;
  /** Caches the data directory's freshly imported seed for later runs. */
  save(): void;
}

/** Set once this process places a snapshot, so the seeder knows the seed rows it finds came without chat memory. */
export const seedSnapshotState = { restored: false };

/**
 * Local snapshot cache for the default seed. It applies only when the result is a pure function of the seed
 * inputs: every default game, no fixture overrides, and a data directory without a database. The LMU opponent
 * index is bound to its source files' identity, so the seeder rebuilds it after a restore. Chat memory survives
 * `--clean`, so a snapshot holds none; the seeder saves the demo chats after a restore.
 */
export function seedSnapshot(options: SeedOptions, databasePath: string): SeedSnapshot | null {
  if (!options.cache || options.playwright || options.force || options.reset || options.fixtures || options.excludedFixtures.length ||
      options.games.join() !== DEFAULT_GAMES.join() || process.env.CI || process.env.RACEIQ_TEST_MODE === "1" || existsSync(databasePath)) {
    return null;
  }
  const dataDir = dirname(databasePath);
  const snapshotDir = join(cacheDir, seedInputKey());
  const marker = join(snapshotDir, completeMarker);
  return {
    restore: () => {
      if (!existsSync(marker)) return false;
      // libsql keeps a database file open after close until its process exits, and Windows cannot delete an open
      // file. The restore therefore runs in its own process, so a failed one can be removed before importing.
      const placed = Bun.spawnSync([process.execPath, import.meta.path, snapshotDir, dataDir], { stdio: ["ignore", "inherit", "inherit"] });
      if (placed.exitCode !== 0) {
        // A partly placed database would pass for existing seed data, so the import must start from none.
        for (const suffix of ["", "-wal", "-shm"]) removeDirectory(`${databasePath}${suffix}`);
        removeDirectory(snapshotDir);
        console.warn("[DB Seed] Discarded unusable seed snapshot; importing fixtures instead.");
        return false;
      }
      const now = new Date();
      utimesSync(marker, now, now);
      console.log(`[DB Seed] Restored seed snapshot ${snapshotDir}; pass --no-cache to import fixtures instead.`);
      seedSnapshotState.restored = true;
      return true;
    },
    save: () => {
      removeDirectory(snapshotDir);
      try {
        snapshotSeededDatabase(dataDir, snapshotDir);
        writeFileSync(marker, "");
      } catch (error) {
        removeDirectory(snapshotDir);
        console.warn(`[DB Seed] Seed snapshot not cached: ${error instanceof Error ? error.message : String(error)}`);
        return;
      }
      const snapshots = readdirSync(cacheDir).map((name) => {
        const path = join(cacheDir, name);
        return { path, usedAt: statSync(join(path, completeMarker), { throwIfNoEntry: false })?.mtimeMs ?? 0 };
      }).sort((a, b) => b.usedAt - a.usedAt);
      for (const stale of snapshots.slice(keptSnapshots)) removeDirectory(stale.path);
    },
  };
}

if (import.meta.main) {
  const [snapshotDir, dataDir] = process.argv.slice(2);
  restoreSeededDatabase(root, dataDir!, join(snapshotDir!, "app.db"), false);
}
