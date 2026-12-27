import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import Database from "libsql";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { restoreSeededDatabase } from "./seeded-database";
import { parseSVM, writeSVM } from "@raceiq/game-lmu-metadata/setups/svm";
import { DEFAULT_GAMES } from "@raceiq/test-support/data/seed-db-options";

export function seedE2ESetupData(repoDir: string, dataDir: string): void {
  const setupHome = resolve(dataDir, "setup-home");
  const accDir = resolve(setupHome, "Documents", "Assetto Corsa Competizione", "Setups", "e2e-car", "e2e-track");
  const acEvoDir = resolve(setupHome, "Saved Games", "ACE", "Car Setups", "e2e-car", "e2e-track");
  mkdirSync(accDir, { recursive: true });
  mkdirSync(acEvoDir, { recursive: true });
  writeFileSync(resolve(accDir, "e2e.json"), JSON.stringify({ carName: "E2E ACC Fixture", basicSetup: {} }));
  copyFileSync(resolve(repoDir, "packages", "test-fixtures", "artifacts", "carsetup", "Default-12312.carsetup"), resolve(acEvoDir, "e2e.carsetup"));

  const lmuDir = resolve(setupHome, "LMU", "UserData", "player", "Settings", "Fuji");
  const lmuFixture = resolve(repoDir, "packages", "game-lmu-metadata", "test", "fixtures", "SECTORFLOW_DRY_LMP3DKR_FUJ_0904_V2_Q.svm");
  mkdirSync(lmuDir, { recursive: true });
  copyFileSync(lmuFixture, resolve(lmuDir, "baseline.svm"));
  const parsed = parseSVM(readFileSync(lmuFixture));
  if (!parsed.ok) throw new Error(parsed.error);
  writeFileSync(resolve(lmuDir, "comparison.svm"), writeSVM(parsed.document, [{ id: "REARWING.RWSetting", delta: 1 }]));
}

export function seedScreenshotData(repoDir: string, dataDir: string): void {
  if (process.env.PW_SEED_SCREENSHOTS !== "1") return;
  provisionSeededData(repoDir, dataDir);
}

/**
 * One path for every e2e data directory that needs the baseline demo data: copy the pre-seeded
 * database when CI (or a local run) provides one, otherwise seed from scratch. Callers run this
 * in setup, never inside a test body, so seeding cost stays out of test timing.
 */
export function provisionSeededData(repoDir: string, dataDir: string): void {
  if (process.env.PW_SEEDED_DATABASE) {
    restoreSeededDatabase(repoDir, dataDir, process.env.PW_SEEDED_DATABASE);
  } else {
    const seedArgs = [
      "run",
      "apps/backend/scripts/data/seed-db.ts",
      `--games=${process.env.PW_SEED_GAMES ?? DEFAULT_GAMES.join(",")}`,
      "--playwright",
    ];
    const result = spawnSync("bun", seedArgs, {
      cwd: repoDir,
      env: {
        ...process.env,
        DATA_DIR: dataDir,
        DB_IN_MEMORY: "0",
        RACEIQ_TEST_MODE: "0",
        SERVER_PASSWORD: "",
      },
      stdio: "inherit",
    });

    if (result.error) throw result.error;
    if (result.status !== 0) {
      const cause = result.signal ? `signal ${result.signal}` : `exit code ${result.status ?? "unknown"}`;
      throw new Error(`Screenshot database seed failed with ${cause}`);
    }
  }

  // Generic screenshot fixtures are not the startup-migration scenario; that flow has isolated coverage.
  const database = new Database(resolve(dataDir, "app.db"));
  try {
    database.prepare("DELETE FROM session_capture_split_jobs WHERE status IN ('queued', 'failed')").run();
  } finally {
    database.close();
  }
}
