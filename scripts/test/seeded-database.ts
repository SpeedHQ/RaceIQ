import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const root = resolve(import.meta.dir, "../..");

export type SeededDatabase = { env: Record<string, string>; prepare(): number; cleanup(): void };

/**
 * Seeded Playwright servers restore one preseeded snapshot (as CI shards do) instead of importing
 * fixtures at startup. A caller-provided PW_SEEDED_DATABASE is reused as-is, so repeated local runs
 * can skip seeding entirely; otherwise one snapshot is prepared in a temporary directory.
 */
export function seededDatabase(): SeededDatabase {
  if (process.env.PW_SEEDED_DATABASE) return { env: {}, prepare: () => 0, cleanup: () => {} };
  const dataDir = mkdtempSync(resolve(tmpdir(), "raceiq-test-data-seed-producer-"));
  return {
    env: { PW_SEEDED_DATABASE: resolve(dataDir, "app.db") },
    prepare: () => Bun.spawnSync([process.execPath, "playwright/support/server/prepare-seeded-database.ts"], {
      cwd: root,
      env: { ...process.env, DATA_DIR: dataDir },
      stdout: "inherit",
      stderr: "inherit",
    }).exitCode ?? 1,
    cleanup: () => rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

// CLI: `bun scripts/test/seeded-database.ts <command...>` runs the command with a preseeded snapshot.
if (import.meta.main) {
  const command = Bun.argv.slice(2);
  if (!command.length) {
    console.error("Usage: bun scripts/test/seeded-database.ts <command> [args...]");
    process.exit(2);
  }
  const seed = seededDatabase();
  let exitCode = 1;
  try {
    exitCode = seed.prepare();
    if (exitCode === 0) {
      exitCode = Bun.spawnSync(command, { env: { ...process.env, ...seed.env }, stdout: "inherit", stderr: "inherit" }).exitCode ?? 1;
    }
  } finally {
    seed.cleanup();
  }
  process.exit(exitCode);
}
