import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import Database from "libsql";

const COMPLETE = "complete.json";
const UNUSED_ENTRY_MS = 30 * 24 * 60 * 60 * 1000;
export const CACHE_ROOT = join(homedir(), ".cache", "raceiq", "release-data");

export function sha256(...parts: (string | Uint8Array)[]): string {
  const hash = new Bun.CryptoHasher("sha256");
  for (const part of parts) hash.update(new Bun.CryptoHasher("sha256").update(part).digest());
  return hash.digest("hex");
}

/** Runs one builder per entry across processes. SQLite's file lock ends with its process, so a killed builder leaves none. */
async function withEntryLock(name: string, build: () => Promise<void>): Promise<void> {
  const lock = new Database(join(CACHE_ROOT, `${name}.lock`));
  try {
    for (;;) {
      try {
        lock.exec("BEGIN EXCLUSIVE");
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== "SQLITE_BUSY") throw error;
        await Bun.sleep(100);
      }
    }
    await build();
    lock.exec("ROLLBACK");
  } finally {
    lock.close();
  }
}

export function removeDirectory(path: string): void {
  rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

/** Returns a finished cache entry, building it once when its key is new. `build` works in `directory`, which never moves. */
export async function cacheEntry(name: string, build: (directory: string) => Promise<void>): Promise<string> {
  const directory = join(CACHE_ROOT, name);
  const complete = join(directory, COMPLETE);
  if (!existsSync(complete)) {
    mkdirSync(CACHE_ROOT, { recursive: true });
    await withEntryLock(name, async () => {
      if (existsSync(complete)) return;
      removeDirectory(directory);
      mkdirSync(directory);
      await build(directory);
      writeFileSync(`${complete}.new`, "{}");
      renameSync(`${complete}.new`, complete);
    });
    removeUnusedEntries();
  }
  const now = new Date();
  utimesSync(complete, now, now);
  return directory;
}

function removeUnusedEntries(): void {
  for (const { name } of readdirSync(CACHE_ROOT, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    const usedAt = statSync(join(CACHE_ROOT, name, COMPLETE), { throwIfNoEntry: false })?.mtimeMs;
    if (usedAt !== undefined && Date.now() - usedAt > UNUSED_ENTRY_MS) removeDirectory(join(CACHE_ROOT, name));
  }
}
