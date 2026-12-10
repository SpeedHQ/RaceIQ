import { rmSync } from "node:fs";
import { join } from "node:path";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import { dashboardAccessMarkerPath } from "@raceiq/runtime-config/dashboard-access-state";
import { parseOptions } from "@raceiq/test-support/data/seed-db-options";
import { seedSnapshot } from "@raceiq/tooling-data/data/seed-snapshot";

const options = parseOptions();
const databasePath = join(resolveDataDir(), process.env.RACEIQ_TEST_MODE === "1" ? "test.db" : "app.db");
if (options.clean) {
  // Reset before importing anything that opens the database. Stop the server first.
  for (const path of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`, dashboardAccessMarkerPath(databasePath)]) {
    rmSync(path, { force: true });
  }
  console.log("[DB Seed] Deleted database and dashboard authentication; dashboard access setup is required again.");
}

const snapshot = seedSnapshot(options, databasePath);
const restored = snapshot?.restore() ?? false;
// Static import would open the database before the explicit reset and snapshot restore above.
// After a restore the seeder finds the seed rows and only rebuilds what a snapshot cannot carry.
await import("./seed-db-runner");
if (!restored) snapshot?.save();
