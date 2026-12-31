import { statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { collectSourceGraph, directoryFiles, hashFiles } from "./source-graph";
import { GAME_PACKS_PIN_PATH, remoteFixturePaths } from "@raceiq/test-support/data/remote-fixtures";
import { FIXTURES } from "@raceiq/test-support/data/fixture-paths";

// Cache key for the seeded database. The seed is a pure function of the code the seeder can execute,
// the data that code reads, the recordings it imports and the locked dependencies, so the key hashes
// exactly those files (current contents, so uncommitted edits count). The CI cache key and the local
// snapshot cache both call this script; it needs no node_modules, so CI runs it before installing.
const root = resolve(import.meta.dir, "../../../..");

// The seeder entry plus everything it spawns or loads by path: seed-db.ts is spawned when no snapshot is
// provided, and the workers are started by the capture pipeline through URLs the import scan cannot follow.
const SEED_ENTRIES = [
  "apps/e2e/support/server/prepare-seeded-database.ts",
  "apps/backend/scripts/data/seed-db.ts",
  "apps/backend/scripts/data/prepare-seed-splits.ts",
  "apps/backend/scripts/data/finalize-seed-sessions.ts",
  "packages/experiments/lap-issues-worker.ts",
  "packages/backend-core/racing-line/solve.ts",
  "apps/backend/src/runtime/startup-worker-entry.ts",
  "apps/backend/src/radio-worker/entry.ts",
  "packages/capture-splitting/src/worker.ts",
  "packages/capture-formats/src/session/source-writer-worker.ts",
  "apps/backend/src/session-capture/live-worker-entry.ts",
  "apps/backend/src/worker-pool/entry.ts",
  "packages/backend-core/session-capture/lmu-opponent-index-worker.ts",
  "packages/game-lmu/src/duckdb-worker.ts",
  "packages/voice-chat/server/recognition-worker.ts",
];

/** Files taken from a local raceiq-fixtures or raceiq-game-packs checkout are not covered by the pins. */
function withOverride(key: string): string {
  const directories = [process.env.RACEIQ_FIXTURES_DIR, process.env.RACEIQ_GAME_PACKS_DIR].filter((directory): directory is string => directory !== undefined && directory !== "");
  if (directories.length === 0) return key;
  const files = directories.flatMap((directory) => [...new Bun.Glob("*/**").scanSync({ cwd: directory, onlyFiles: true })].sort().map((file) => {
    const { size, mtimeMs } = statSync(join(directory, file));
    return `${file}:${size}:${mtimeMs}`;
  }));
  return new Bun.CryptoHasher("sha256").update([key, ...files].join("\n")).digest("hex");
}

export function seedInputKey(repoRoot = root): string {
  const fixtureDirectories = [...new Set(Object.values(FIXTURES).flat().map((fixture) => dirname(fixture)))].sort();
  // Remote fixtures are absent until pulled, so the pin stands for their content.
  const remote = new Set(remoteFixturePaths(repoRoot));
  const fixtureFiles = fixtureDirectories.flatMap((directory) => directoryFiles(repoRoot, directory)).filter((file) => !remote.has(file));
  const { files } = collectSourceGraph(repoRoot, SEED_ENTRIES);
  return withOverride(hashFiles(repoRoot, [...files, ...fixtureFiles, "packages/test-fixtures/remote-fixtures.json", GAME_PACKS_PIN_PATH, "bun.lock", "package.json"]));
}

if (import.meta.main) {
  // `--files` lists the graph the key covers instead of the key.
  if (Bun.argv.includes("--files")) console.log(JSON.stringify(collectSourceGraph(root, SEED_ENTRIES)));
  else console.log(seedInputKey());
}
