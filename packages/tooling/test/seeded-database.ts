import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { createFixtureNeeds } from "@raceiq/test-support/data/fixture-needs";
import { FIXTURES } from "@raceiq/test-support/data/fixture-paths";
import { pullRemoteFixtures, remoteFixturePaths } from "@raceiq/test-support/data/remote-fixtures";

const root = resolve(import.meta.dir, "../../..");
const localCacheDir = resolve(root, "apps", "e2e", "test-data-seed-cache");
const completeMarker = ".complete";
// Switching between a few branches should not re-seed each time.
const keptSnapshots = 3;

export type SeededDatabase = { env: Record<string, string>; prepare(): Promise<number>; cleanup(): void };

/** Downloads what the Playwright specs under the given directories read. */
export async function pullSpecFixtures(directories: string[] = ["apps/e2e", "packages"]): Promise<void> {
  const specs = directories.flatMap((directory) =>
    [...new Bun.Glob("**/*.spec.ts").scanSync({ cwd: resolve(root, directory), onlyFiles: true })]
      .map((file) => `${directory}/${file.replaceAll("\\", "/")}`)
      .filter((file) => !file.includes("node_modules/")),
  );
  const { needed } = createFixtureNeeds(root)(specs);
  if (needed.size > 0) await pullRemoteFixtures([...needed], { root });
}

/** Index fixtures download their own parts while seeding; recordings listed directly must be pulled first. */
async function pullSeedFixtures(): Promise<void> {
  const remote = new Set(remoteFixturePaths(root));
  const direct = Object.values(FIXTURES).flat().filter((path) => remote.has(path));
  if (direct.length > 0) await pullRemoteFixtures(direct, { root });
}

function output(command: string[]): string {
  const result = Bun.spawnSync(command, { cwd: root, stdout: "pipe", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")} exited with ${result.exitCode}`);
  return result.stdout.toString();
}

/**
 * Content key of everything the seeded snapshot is built from, including uncommitted edits. The CI
 * seeded-database cache key calls the same script.
 */
function seedInputKey(): string {
  return output([process.execPath, "packages/tooling-data/src/data/seed-fixture-key.ts"]).trim();
}

async function produce(dataDir: string): Promise<number> {
  await pullSeedFixtures();
  return Bun.spawnSync([process.execPath, "apps/e2e/support/server/prepare-seeded-database.ts"], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dataDir },
    stdout: "inherit",
    stderr: "inherit",
  }).exitCode ?? 1;
}

const removeDirectory = (path: string): void => rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });

/** Removes incomplete snapshots and all but the most recently used complete ones. */
function pruneSnapshots(): void {
  const complete: { path: string; usedAt: number }[] = [];
  for (const name of readdirSync(localCacheDir)) {
    const path = resolve(localCacheDir, name);
    const marker = resolve(path, completeMarker);
    if (existsSync(marker)) complete.push({ path, usedAt: statSync(marker).mtimeMs });
    else removeDirectory(path);
  }
  complete.sort((a, b) => b.usedAt - a.usedAt);
  for (const stale of complete.slice(keptSnapshots)) removeDirectory(stale.path);
}

/** Local runs keep the most recently used snapshots by seed-input key, so unchanged inputs skip seeding entirely. */
function cachedSeededDatabase(): SeededDatabase {
  const dataDir = resolve(localCacheDir, seedInputKey());
  return {
    env: { PW_SEEDED_DATABASE: resolve(dataDir, "app.db") },
    prepare: async () => {
      const marker = resolve(dataDir, completeMarker);
      if (existsSync(marker)) {
        const now = new Date();
        utimesSync(marker, now, now);
        console.log(`[E2E Seed] Reusing seeded snapshot ${dataDir}`);
        return 0;
      }
      mkdirSync(localCacheDir, { recursive: true });
      pruneSnapshots();
      removeDirectory(dataDir);
      const exitCode = await produce(dataDir);
      if (exitCode === 0) {
        writeFileSync(marker, "");
        pruneSnapshots();
      } else removeDirectory(dataDir);
      return exitCode;
    },
    cleanup: () => {},
  };
}

/**
 * Seeded Playwright servers restore one preseeded snapshot (as CI shards do) instead of importing
 * fixtures at startup. A caller-provided PW_SEEDED_DATABASE is reused as-is. Local runs cache the
 * snapshot by seed-input key; CI without an artifact prepares one in a temporary directory.
 */
export function seededDatabase(): SeededDatabase {
  if (process.env.PW_SEEDED_DATABASE) return { env: {}, prepare: async () => 0, cleanup: () => {} };
  if (!process.env.CI) return cachedSeededDatabase();
  const dataDir = mkdtempSync(resolve(tmpdir(), "raceiq-test-data-seed-producer-"));
  return {
    env: { PW_SEEDED_DATABASE: resolve(dataDir, "app.db") },
    prepare: () => produce(dataDir),
    cleanup: () => rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  };
}

// CLI: `bun packages/tooling/test/seeded-database.ts <command...>` runs the command with a preseeded snapshot.
if (import.meta.main) {
  const command = Bun.argv.slice(2);
  if (!command.length) {
    console.error("Usage: bun packages/tooling/test/seeded-database.ts <command> [args...]");
    process.exit(2);
  }
  const seed = seededDatabase();
  let exitCode = 1;
  try {
    exitCode = await seed.prepare();
    if (exitCode === 0) {
      exitCode = Bun.spawnSync(command, { env: { ...process.env, ...seed.env }, stdout: "inherit", stderr: "inherit" }).exitCode ?? 1;
    }
  } finally {
    seed.cleanup();
  }
  process.exit(exitCode);
}
