import { expect, test } from "bun:test";
import Database from "libsql";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAccMigrationFixture } from "../support/upgrade/release-database";
import { ROOT, command, upgradeEnvironment, type UpgradeServer } from "../support/upgrade/upgrade-server";
import { openUpgrade, settled } from "../support/upgrade/classification-migration";
import { removeProcessDirectory } from "../support/upgrade/process";

type LapRow = { id: number; raw_byte_offset: number | null; raw_frame_count: number; classification: string | null; is_valid: number; invalid_reason: string | null };

// A classification version bump re-inventories recordings made by the current build, so the
// migration must re-detect exactly the lap windows that recording and import stored.
test("classification migration re-detects current-build recordings exactly", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-current-"));
  const dataDir = join(directory, "data");
  let server: UpgradeServer | undefined;
  try {
    await command([process.execPath, "run", "db:seed", "--games=acc", `--fixtures=${createAccMigrationFixture(directory)}`], ROOT, upgradeEnvironment(dataDir));
    const database = new Database(join(dataDir, "app.db"));
    let seeded: LapRow[];
    try {
      seeded = database.prepare("SELECT id,raw_byte_offset,raw_frame_count,classification,is_valid,invalid_reason FROM laps ORDER BY id").all() as LapRow[];
      expect(seeded.length).toBeGreaterThan(1);
      // Rewind to the state a version bump starts from: unclassified laps and a stale inventory.
      database.exec("UPDATE laps SET classification=NULL; DELETE FROM classification_migration_recordings; UPDATE classification_migration_meta SET version=0 WHERE id=1;");
    } finally {
      database.close();
    }

    const running = await openUpgrade(dataDir);
    server = running.server;
    expect(await settled(running.address)).toMatchObject({ total: 1, completed: 1, limited: 0, failed: 0 });

    const migrated = new Database(join(dataDir, "app.db"));
    try {
      expect(migrated.prepare("SELECT state,reason FROM classification_migration_recordings").all()).toEqual([{ state: "completed", reason: null }]);
      expect(migrated.prepare("SELECT id,raw_byte_offset,raw_frame_count,classification,is_valid,invalid_reason FROM laps ORDER BY id").all()).toEqual(seeded);
    } finally {
      migrated.close();
    }
  } finally {
    await server?.stop();
    await removeProcessDirectory(directory);
  }
}, 180_000);
