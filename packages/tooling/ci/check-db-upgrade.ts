import { existsSync } from "node:fs";
import { join } from "node:path";
import { createFixtureNeeds } from "@raceiq/test-support/data/fixture-needs";

const baseRef = process.env.GITHUB_BASE_REF;
const upgradeDataDir = process.env.UPGRADE_DATA_DIR;
const runnerTemp = process.env.RUNNER_TEMP;

if (!baseRef) throw new Error("GITHUB_BASE_REF is required");
if (!upgradeDataDir) throw new Error("UPGRADE_DATA_DIR is required");
if (!runnerTemp) throw new Error("RUNNER_TEMP is required");

function run(command: string[], options: Parameters<typeof Bun.spawn>[1] = {}): void {
  const result = Bun.spawnSync(command, { ...options, stdout: "inherit", stderr: "inherit" });
  if (result.exitCode !== 0) throw new Error(`Command failed (${result.exitCode}): ${command.join(" ")}`);
}

const fetchAttempts = 3;
for (let attempt = 1; ; attempt++) {
  const fetch = Bun.spawnSync(["git", "fetch", "--no-tags", "origin", baseRef], {
    stdout: "inherit",
    stderr: "inherit",
  });
  if (fetch.exitCode === 0) break;
  // GitHub occasionally answers fetches with transient 5xx errors.
  if (attempt === fetchAttempts) throw new Error(`git fetch of origin/${baseRef} failed after ${fetchAttempts} attempts`);
  console.warn(`git fetch failed (exit ${fetch.exitCode}); retrying in ${attempt * 5}s`);
  Bun.sleepSync(attempt * 5000);
}
// The base branch may gain migrations after this branch started; those are not this branch's changes.
const mergeBase = Bun.spawnSync(["git", "merge-base", "HEAD", `origin/${baseRef}`], { stderr: "inherit" });
if (mergeBase.exitCode !== 0) throw new Error(`Unable to find the common commit of HEAD and origin/${baseRef}`);
const base = mergeBase.stdout.toString().trim();
const changed = Bun.spawnSync(["git", "diff", "--quiet", base, "--", "packages/db/migrations.ts"]);
if (changed.exitCode === 0) {
  console.log("No migration script changes; skipping seeded upgrade test.");
  process.exit(0);
}
if (changed.exitCode !== 1) throw new Error("Unable to compare migration script with base branch");

const fixtureTool = "packages/test-support/src/data/remote-fixtures.ts";
const upgradeFixture = "packages/test-fixtures/artifacts/sessions/iracing-navarra-mx5-2026-10-19.ibt";
const upgradeTest = "apps/backend/test/integration/db/database-path.test.ts";
run([process.execPath, fixtureTool, upgradeFixture, ...createFixtureNeeds(process.cwd())([upgradeTest]).external]);

const baseDir = join(runnerTemp, "raceiq-base");
try {
  run(["git", "worktree", "add", "--detach", baseDir, base]);
  run([process.execPath, "install", "--frozen-lockfile"], { cwd: baseDir });
  // A base revision without the pull tool still has its fixtures in git.
  if (existsSync(join(baseDir, fixtureTool))) run([process.execPath, fixtureTool, upgradeFixture], { cwd: baseDir });
  run([process.execPath, "run", "db:seed", "--clean", "--games=iracing"], {
    cwd: baseDir,
    env: { ...process.env, DATA_DIR: upgradeDataDir },
  });
  run([process.execPath, "test", `./${upgradeTest}`, "--timeout", "120000"], {
    env: {
      ...process.env,
      RACEIQ_DB_UPGRADE_TESTS: "1",
      RACEIQ_UPGRADE_DATA_DIR: upgradeDataDir,
    },
  });
} finally {
  run(["git", "worktree", "remove", "--force", baseDir]);
}
