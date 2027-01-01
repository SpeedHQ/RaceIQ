import { expect, test } from "bun:test";
import { client, db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { CLASSIFICATION_MIGRATION_VERSION, getClassificationMigrationStatus, listClassificationMigrationRecordings, reconcileClassificationMigrationInventory } from "@raceiq/backend-core/session-capture/classification-migration";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

if (!process.env.RACEIQ_CLASSIFICATION_STATUS_CHILD) {
  test("historical classification status uses an isolated database", async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-status-"));
    try {
      const child = Bun.spawn([process.execPath, "test", import.meta.path], {
        env: { ...process.env, DATA_DIR: directory, RACEIQ_TEST_DATA_DIR: directory, RACEIQ_CLASSIFICATION_STATUS_CHILD: "1" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [code, stdout, stderr] = await Promise.all([
        child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
      ]);
      if (code !== 0) throw new Error(`Classification status scenario failed (${code}):\n${stdout}\n${stderr}`);
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }, 40_000);
}
if (process.env.RACEIQ_CLASSIFICATION_STATUS_CHILD) {

test("historical classification ignores summary work from sessions created after its cutoff", async () => {
  const originalMeta = (await client.execute("SELECT version,cutoff_session_id FROM classification_migration_meta WHERE id=1")).rows[0]!;
  const originalDirty = (await client.execute("SELECT session_id,metadata_dirty,capture_dirty FROM dashboard_summary_state WHERE metadata_dirty=1 OR capture_dirty=1")).rows;
  const historical = await db.insert(sessions).values({ gameId: "ams2", carId: "test", trackId: "test", ownership: "mine" }).returning().get();
  const newer = await db.insert(sessions).values({ gameId: "ac-evo", carId: "test", trackId: "test", ownership: "mine" }).returning().get();
  try {
    await client.execute("UPDATE dashboard_summary_state SET metadata_dirty=0,capture_dirty=0");
    await client.execute({ sql: "UPDATE classification_migration_meta SET version=?,cutoff_session_id=? WHERE id=1", args: [CLASSIFICATION_MIGRATION_VERSION, historical!.id] });
    await client.execute({ sql: "INSERT INTO classification_migration_recordings(recording_id,source_key,version,state) VALUES('test-complete','session:' || ?,?,'completed')", args: [historical!.id, CLASSIFICATION_MIGRATION_VERSION] });
    await client.execute({ sql: "UPDATE dashboard_summary_state SET metadata_dirty=0,capture_dirty=0 WHERE session_id IN (?,?)", args: [historical!.id, newer!.id] });
    await client.execute({ sql: "UPDATE dashboard_summary_state SET capture_dirty=1,capture_ready=0 WHERE session_id=?", args: [newer!.id] });
    expect(await getClassificationMigrationStatus()).toMatchObject({ status: "complete", aggregatesPending: false });
    expect(await listClassificationMigrationRecordings(10)).not.toBeNull();
    await client.execute({ sql: "UPDATE dashboard_summary_state SET capture_dirty=1,capture_ready=1 WHERE session_id=?", args: [historical!.id] });
    expect(await getClassificationMigrationStatus()).toMatchObject({ status: "running", aggregatesPending: true });
    await client.execute({ sql: "UPDATE dashboard_summary_state SET capture_dirty=0 WHERE session_id=?", args: [historical!.id] });
    expect(await getClassificationMigrationStatus()).toMatchObject({ status: "complete", aggregatesPending: false });
  } finally {
    await client.execute("DELETE FROM classification_migration_recordings WHERE recording_id='test-complete'");
    for (const row of originalDirty) {
      await client.execute({ sql: "UPDATE dashboard_summary_state SET metadata_dirty=?,capture_dirty=? WHERE session_id=?", args: [row.metadata_dirty, row.capture_dirty, row.session_id] });
    }
    await client.execute({ sql: "DELETE FROM sessions WHERE id IN (?,?)", args: [historical!.id, newer!.id] });
    await client.execute({ sql: "UPDATE classification_migration_meta SET version=?,cutoff_session_id=? WHERE id=1", args: [originalMeta.version!, originalMeta.cutoff_session_id!] });
  }
});

test("inventory cleanup removes only recordings without an eligible session", async () => {
  const base = { gameId: "ams2", carId: "test", trackId: "test" } as const;
  const missing = await db.insert(sessions).values(base).returning().get();
  await db.insert(sessions).values([{ ...base, rawFile: "/shared.bin" }, { ...base, rawFile: "/shared.bin" }]).run();
  await db.insert(sessions).values({ ...base, rawFile: "/motec.bin", source: "motec" }).run();
  const ibt = await db.insert(sessions).values({ ...base, gameId: "iracing", rawFile: "/imported.ibt", source: "ibt" }).returning().get();
  await db.insert(sessions).values({ ...base, rawFile: "/newer.bin" }).run();
  await client.execute({ sql: "UPDATE classification_migration_meta SET version=?,cutoff_session_id=? WHERE id=1", args: [CLASSIFICATION_MIGRATION_VERSION, ibt.id] });
  await client.execute("DELETE FROM classification_migration_recordings");
  await reconcileClassificationMigrationInventory();
  for (const key of ["session:999999", "file:/motec.bin", "file:/imported.ibt", "file:/newer.bin", "file:/gone.bin"]) {
    await client.execute({ sql: "INSERT INTO classification_migration_recordings(recording_id,source_key,version,state) VALUES('test:' || ?,?,?,'completed')", args: [key, key, CLASSIFICATION_MIGRATION_VERSION] });
  }
  await reconcileClassificationMigrationInventory();
  const kept = await client.execute("SELECT source_key FROM classification_migration_recordings ORDER BY source_key");
  expect(kept.rows.map((row) => String(row.source_key))).toEqual(["file:/shared.bin", `session:${missing.id}`]);
});
}
