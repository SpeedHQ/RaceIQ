/**
 * Test data-directory setup, imported first by `./test-preload` so it runs for
 * EVERY `bun test` invocation, including bare single-file runs.
 *
 * Each process owns an isolated temporary data directory unless the suite runner
 * explicitly supplies RACEIQ_TEST_DATA_DIR. Never use an inherited DATA_DIR:
 * test maintenance may delete captures missing from the test database.
 *
 * This module only prepares the environment and must stay free of database
 * imports: packages/db/index.ts resolves its data directory at import time. It must
 * also stay synchronous (no top-level await): sibling imports of the preload
 * would otherwise evaluate before it finishes.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { ROOT_DIR } from "@raceiq/runtime-config/paths";

function setupDataDir() {
  const releaseEnvironment = readFileSync(resolve(ROOT_DIR, ".env.development"), "utf8");
  for (const line of releaseEnvironment.split(/\r?\n/)) {
    const separator = line.indexOf("=");
    if (separator < 1) continue;
    const name = line.slice(0, separator);
    if (!["RACEIQ_FEATURE_F1_EXPERIMENTS", "RACEIQ_FEATURE_GAME_OVERLAYS"].includes(name)) continue;
    process.env[name] = line.slice(separator + 1);
  }

  // Each Bun process gets its own database. The suite runner passes its isolated
  // directory explicitly; standalone `bun test` runs allocate one here.
  const ownsTestDataDir = !process.env.RACEIQ_TEST_DATA_DIR;
  const testDataDir = ownsTestDataDir
    ? mkdtempSync(resolve(tmpdir(), "raceiq-test-"))
    : resolve(process.env.RACEIQ_TEST_DATA_DIR!);
  process.env.RACEIQ_TEST_MODE = "1";
  process.env.DATA_DIR = testDataDir;

  mkdirSync(testDataDir, { recursive: true });
  for (const suffix of ["", "-wal", "-shm"]) {
    try {
      rmSync(resolve(testDataDir, `test.db${suffix}`), {
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
    }
  }
  // Start each run from valid settings, even after an interrupted test left
  // behind an intentionally invalid fixture value in an explicit test directory.
  writeFileSync(resolve(testDataDir, "settings.json"), "{}\n");

  // Remove the directory once every suite and global teardown (database close)
  // has finished, so no open handle keeps it alive on Windows.
  process.on("exit", () => {
    try {
      rmSync(testDataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch (error) {
      if (process.platform !== "win32" || (error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
    }
  });
}

if (process.env.RACEIQ_UNIT_TESTS !== "1") setupDataDir();
