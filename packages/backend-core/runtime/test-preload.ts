/**
 * Test preload that owns the data directory and database for a `bun test` process.
 *
 * `@raceiq/db/test-data-dir` MUST be imported first: it assigns DATA_DIR synchronously, and
 * packages/db/index.ts resolves its data directory at import time. ES module
 * evaluation follows import order.
 *
 * Bun awaits the preload, so suites only start once the DB is ready.
 */
import { afterAll } from "bun:test";
import "@raceiq/db/test-data-dir";
import { closeDb } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { disposeProcessResources } from "./process-disposers";

if (process.env.RACEIQ_UNIT_TESTS !== "1") {
  await initDb();

  /**
   * Global teardown. `bun test` runs every suite in ONE process, and the libsql
   * client / pipeline maintenance interval are module-level singletons shared by
   * all of them. Closing either from a per-suite `afterAll` yanks the DB out from
   * under every file that runs later (with an in-memory DB that means the schema
   * itself disappears). So it happens exactly once, here, after the whole run —
   * otherwise those handles keep the process alive and the runner appears to hang
   * on whichever suite happened to finish last.
   *
   * Modules that own such resources register them in process-disposers when
   * they load, so this preload never imports them. Importing them here would
   * make their whole import graph an input of every test task.
   */
  afterAll(() => {
    disposeProcessResources();
    closeDb();
  });
}
