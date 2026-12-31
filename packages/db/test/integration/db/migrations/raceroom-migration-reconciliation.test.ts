import { describe, expect, test } from "bun:test";
import { createClient } from "@libsql/client/sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { raceroomMigrationRelocations, raceroomTimingProvenanceRelocation, reconcileMigrationHistory } from "@raceiq/db/migration-history";
import { migrations } from "@raceiq/db/migrations";
import { bootstrap, newClient, runMigrations } from "@raceiq/db/test-support/migrations";

const raceRoomHistory = raceroomTimingProvenanceRelocation;

async function reconcile(client: Parameters<typeof reconcileMigrationHistory>[0]) {
  await reconcileMigrationHistory(client, raceroomMigrationRelocations, migrations);
}

async function createHistoricalRaceRoomDb() {
  const client = newClient();
  await bootstrap(client);
  await runMigrations(client, 91);
  await client.execute(
    "INSERT INTO sessions (id, car_id, track_id, game_id) VALUES (1, 'volvo-s40-st', 'brands-hatch-indy', 'raceroom')",
  );
  await client.execute("INSERT INTO laps (id, session_id, lap_number, lap_time) VALUES (7, 1, 5, 55.995)");
  await client.execute("ALTER TABLE laps ADD COLUMN timing_source TEXT CHECK(timing_source IN ('native','derived-boundary'))");
  await client.execute("UPDATE laps SET timing_source = 'native' WHERE id = 7");
  await client.execute({
    sql: "INSERT INTO schema_migrations (version, name, applied_at) VALUES (92, ?, ?)",
    args: [raceRoomHistory.name, "2026-12-24 20:11:12"],
  });
  return client;
}

async function createHistoricalLocal104105Db() {
  const client = newClient();
  await bootstrap(client);
  await runMigrations(client, 103);
  await client.execute(
    `INSERT INTO sessions (id, car_id, track_id, game_id, ownership, raw_file)
     VALUES (1, 'volvo-s40-st', 'brands-hatch-indy', 'raceroom', 'mine', 'rr-capture.bin')`,
  );
  await client.execute("INSERT INTO laps (id, session_id, lap_number, lap_time) VALUES (7, 1, 5, 55.995)");
  await client.execute("ALTER TABLE laps ADD COLUMN timing_source TEXT CHECK(timing_source IN ('native','derived-boundary'))");
  await client.execute("UPDATE laps SET timing_source = 'native' WHERE id = 7");
  const summaryMigration = migrations.find((migration) => migration.version === 107)!;
  for (const sql of summaryMigration.sql) await client.execute(sql);
  await client.execute(`INSERT INTO schema_migrations (version, name, applied_at) VALUES
    (104, 'lap timing provenance', 'local-provenance-time'),
    (105, 'requeue RaceRoom summaries for native track metadata', 'local-summary-time')`);
  return client;
}

async function expectRacePlanTables(client: Parameters<typeof reconcileMigrationHistory>[0]) {
  const rows = await client.execute(
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('race_plans','active_race_plans') ORDER BY name",
  );
  expect(rows.rows.map((row) => row.name)).toEqual(["active_race_plans", "race_plans"]);
}

describe("RaceRoom migration history reconciliation", () => {
  test("fresh installation applies upstream v92 and RaceRoom v106/v107", async () => {
    const client = newClient();
    try {
      await bootstrap(client);
      await reconcile(client);
      expect(await runMigrations(client)).toBe(migrations.length);
      await expectRacePlanTables(client);
      const history = await client.execute("SELECT version, name FROM schema_migrations WHERE version IN (92,104,105,106,107) ORDER BY version");
      expect(history.rows.map((row) => ({ version: Number(row.version), name: String(row.name) }))).toEqual([
        { version: 92, name: "persist saved race plans" },
        { version: 104, name: "lap slice indexes" },
        { version: 105, name: "session suspension idle" },
        { version: 106, name: "lap timing provenance" },
        { version: 107, name: "requeue RaceRoom summaries for native track metadata" },
      ]);
    } finally {
      client.close();
    }
  });

  test("existing upstream installation keeps v92 and runs later migrations", async () => {
    const client = newClient();
    try {
      await bootstrap(client);
      await runMigrations(client, 91);
      await runMigrations(client);
      await reconcile(client);
      await expectRacePlanTables(client);
      const racePlans = await client.execute("SELECT name FROM schema_migrations WHERE version=92");
      expect(racePlans.rows.map((row) => String(row.name))).toEqual(["persist saved race plans"]);
      expect((await client.execute("SELECT name FROM schema_migrations WHERE version=106")).rows.map((row) => String(row.name)))
        .toEqual(["lap timing provenance"]);
      expect((await client.execute("SELECT name FROM schema_migrations WHERE version=107")).rows.map((row) => String(row.name)))
        .toEqual(["requeue RaceRoom summaries for native track metadata"]);
    } finally {
      client.close();
    }
  });

  test("historical RaceRoom v92 moves transactionally to v106 and preserves lap data and timestamp", async () => {
    const client = await createHistoricalRaceRoomDb();
    try {
      await reconcile(client);
      const moved = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE name='lap timing provenance'");
      expect(moved.rows.map((row) => ({ version: Number(row.version), name: String(row.name), applied_at: String(row.applied_at) })))
        .toEqual([{ version: 106, name: "lap timing provenance", applied_at: "2026-12-24 20:11:12" }]);
      await runMigrations(client);
      await expectRacePlanTables(client);
      const lap = await client.execute("SELECT id, lap_time, timing_source FROM laps WHERE id=7");
      expect(lap.rows.map((row) => ({ id: Number(row.id), lap_time: Number(row.lap_time), timing_source: String(row.timing_source) })))
        .toEqual([{ id: 7, lap_time: 55.995, timing_source: "native" }]);
      const upstream = await client.execute("SELECT name FROM schema_migrations WHERE version=92");
      expect(upstream.rows.map((row) => String(row.name))).toEqual(["persist saved race plans"]);
      expect((await client.execute("SELECT name FROM schema_migrations WHERE version=104")).rows.map((row) => String(row.name)))
        .toEqual(["lap slice indexes"]);
      expect((await client.execute("SELECT name FROM schema_migrations WHERE version=107")).rows.map((row) => String(row.name)))
        .toEqual(["requeue RaceRoom summaries for native track metadata"]);
    } finally {
      client.close();
    }
  });

  test("historical local v104/v105 moves atomically and lets upstream v104 and v105 run", async () => {
    const client = await createHistoricalLocal104105Db();
    try {
      await reconcile(client);
      const moved = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version BETWEEN 104 AND 107 ORDER BY version");
      expect(moved.rows.map((row) => ({ version: Number(row.version), name: String(row.name), applied_at: String(row.applied_at) })))
        .toEqual([
          { version: 106, name: "lap timing provenance", applied_at: "local-provenance-time" },
          { version: 107, name: "requeue RaceRoom summaries for native track metadata", applied_at: "local-summary-time" },
        ]);
      expect((await client.execute("SELECT session_id, capture_dirty, capture_ready FROM dashboard_summary_state WHERE session_id=1")).rows.map((row) => ({
        sessionId: Number(row.session_id), captureDirty: Number(row.capture_dirty), captureReady: Number(row.capture_ready),
      }))).toEqual([{ sessionId: 1, captureDirty: 1, captureReady: 1 }]);
      expect(await runMigrations(client, 107)).toBe(2);
      expect((await client.execute("SELECT name FROM schema_migrations WHERE version=104")).rows.map((row) => String(row.name)))
        .toEqual(["lap slice indexes"]);
      expect((await client.execute("SELECT id, lap_time, timing_source FROM laps WHERE id=7")).rows.map((row) => ({
        id: Number(row.id), lapTime: Number(row.lap_time), timingSource: String(row.timing_source),
      }))).toEqual([{ id: 7, lapTime: 55.995, timingSource: "native" }]);
      await reconcile(client);
      expect(await runMigrations(client, 107)).toBe(0);
    } finally {
      client.close();
    }
  });

  test("preview v105/v106 moves up and lets upstream v105 run", async () => {
    const client = newClient();
    try {
      await bootstrap(client);
      await runMigrations(client, 104);
      await client.execute("INSERT INTO sessions (id, car_id, track_id, game_id) VALUES (1, '252', '263', 'raceroom')");
      await client.execute("INSERT INTO laps (id, session_id, lap_number, lap_time) VALUES (7, 1, 5, 55.995)");
      await client.execute("ALTER TABLE laps ADD COLUMN timing_source TEXT CHECK(timing_source IN ('native','derived-boundary'))");
      await client.execute("UPDATE laps SET timing_source = 'native' WHERE id = 7");
      await client.execute(`INSERT INTO schema_migrations (version, name, applied_at) VALUES
        (105, 'lap timing provenance', 'preview-provenance-time'),
        (106, 'requeue RaceRoom summaries for native track metadata', 'preview-summary-time')`);
      await reconcile(client);
      expect(await runMigrations(client, 107)).toBe(1);
      const history = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version >= 105 ORDER BY version");
      expect(history.rows.map((row) => ({ version: Number(row.version), name: String(row.name), applied_at: String(row.applied_at) })))
        .toEqual([
          { version: 105, name: "session suspension idle", applied_at: expect.any(String) },
          { version: 106, name: "lap timing provenance", applied_at: "preview-provenance-time" },
          { version: 107, name: "requeue RaceRoom summaries for native track metadata", applied_at: "preview-summary-time" },
        ]);
      expect((await client.execute("SELECT timing_source FROM laps WHERE id=7")).rows.map((row) => String(row.timing_source))).toEqual(["native"]);
    } finally {
      client.close();
    }
  });

  test("a released database is untouched by reconciliation and runs only the new migrations", async () => {
    const client = newClient();
    try {
      await bootstrap(client);
      await runMigrations(client, 105);
      const before = await client.execute("SELECT version, name, applied_at FROM schema_migrations ORDER BY version");
      await reconcile(client);
      const after = await client.execute("SELECT version, name, applied_at FROM schema_migrations ORDER BY version");
      expect(after.rows).toEqual(before.rows);
      expect(await runMigrations(client)).toBe(migrations.filter((migration) => migration.version > 105).length);
    } finally {
      client.close();
    }
  });

  test("actual startup upgrades historical local v104/v105 and runs upstream v104", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "raceiq-rr-local-migrations-"));
    const databasePath = join(dataDir, "test.db");
    const seed = createClient({ url: `file:${databasePath}` });
    try {
      await bootstrap(seed);
      await runMigrations(seed, 103);
      await seed.execute(
        `INSERT INTO sessions (id, car_id, track_id, game_id, ownership, raw_file)
         VALUES (1, 'volvo-s40-st', 'brands-hatch-indy', 'raceroom', 'mine', 'rr-capture.bin')`,
      );
      await seed.execute("INSERT INTO laps (id, session_id, lap_number, lap_time) VALUES (7, 1, 5, 55.995)");
      await seed.execute("ALTER TABLE laps ADD COLUMN timing_source TEXT CHECK(timing_source IN ('native','derived-boundary'))");
      await seed.execute("UPDATE laps SET timing_source = 'native' WHERE id = 7");
      const summaryMigration = migrations.find((migration) => migration.version === 107)!;
      for (const sql of summaryMigration.sql) await seed.execute(sql);
      await seed.execute(`INSERT INTO schema_migrations (version, name, applied_at) VALUES
        (104, 'lap timing provenance', 'startup-provenance-time'),
        (105, 'requeue RaceRoom summaries for native track metadata', 'startup-summary-time')`);
    } finally {
      seed.close();
    }

    const root = resolve(import.meta.dir, "../../../../../..");
    const start = async () => {
      const child = Bun.spawn([process.execPath, "--eval", `
        import { closeDb } from "./packages/db/index";
        import { initDb } from "./packages/db/init";
        try { await initDb(); process.exitCode = 0; }
        catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 17; }
        finally { closeDb(); }
      `], {
        cwd: root,
        env: { ...process.env, DATA_DIR: dataDir, RACEIQ_TEST_MODE: "1", DB_IN_MEMORY: "0" },
        stdout: "pipe",
        stderr: "pipe",
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ]);
      return { exitCode, output: `${stdout}\n${stderr}` };
    };

    try {
      const first = await start();
      expect(first.exitCode).toBe(0);
      expect(first.output).toContain("v104: lap slice indexes");
      expect(first.output).toContain("v105: session suspension idle");
      expect(first.output).not.toContain("v106: lap timing provenance");
      expect(first.output).not.toContain("v107: requeue RaceRoom summaries");

      const inspect = createClient({ url: `file:${databasePath}` });
      try {
        const history = await inspect.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version BETWEEN 104 AND 107 ORDER BY version");
        expect(history.rows.map((row) => ({ version: Number(row.version), name: String(row.name), appliedAt: String(row.applied_at) })))
          .toEqual([
            { version: 104, name: "lap slice indexes", appliedAt: expect.any(String) },
            { version: 105, name: "session suspension idle", appliedAt: expect.any(String) },
            { version: 106, name: "lap timing provenance", appliedAt: "startup-provenance-time" },
            { version: 107, name: "requeue RaceRoom summaries for native track metadata", appliedAt: "startup-summary-time" },
          ]);
        expect((await inspect.execute("SELECT timing_source FROM laps WHERE id=7")).rows.map((row) => String(row.timing_source)))
          .toEqual(["native"]);
        expect((await inspect.execute("SELECT session_id FROM dashboard_summary_state WHERE session_id=1")).rows.map((row) => Number(row.session_id)))
          .toEqual([1]);
        expect(await runMigrations(inspect)).toBe(0);
      } finally {
        inspect.close();
      }
    } finally {
      Bun.gc(true);
      await Bun.sleep(50);
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("repeated startup and migration runs are idempotent", async () => {
    const client = await createHistoricalRaceRoomDb();
    try {
      await reconcile(client);
      await runMigrations(client);
      await reconcile(client);
      expect(await runMigrations(client)).toBe(0);
      await reconcile(client);
      expect(await runMigrations(client)).toBe(0);
      await expectRacePlanTables(client);
    } finally {
      client.close();
    }
  });

  test("rejects unexpected v92 identity without changing the ledger", async () => {
    const client = await newClient();
    try {
      await bootstrap(client);
      await client.execute("CREATE TABLE laps (id INTEGER PRIMARY KEY)");
      await client.execute("ALTER TABLE laps ADD COLUMN timing_source TEXT");
      await client.execute("INSERT INTO schema_migrations (version, name, applied_at) VALUES (92, 'unexpected migration', 'old')");
      await expect(reconcile(client)).rejects.toThrow("Migration history conflict at v92");
      const rows = await client.execute("SELECT version, name, applied_at FROM schema_migrations");
      expect(rows.rows.map((row) => ({ version: Number(row.version), name: String(row.name), applied_at: String(row.applied_at) })))
        .toEqual([{ version: 92, name: "unexpected migration", applied_at: "old" }]);
    } finally {
      client.close();
    }
  });

  test("preflights later unknown history before relocating historical RaceRoom v92", async () => {
    const client = await createHistoricalRaceRoomDb();
    try {
      await client.execute("INSERT INTO schema_migrations (version, name, applied_at) VALUES (999, 'unknown future migration', 'future-time')");
      const before = await client.execute("SELECT version, name, applied_at FROM schema_migrations ORDER BY version");
      await expect(reconcile(client)).rejects.toThrow("Migration history conflict at v999");
      const after = await client.execute("SELECT version, name, applied_at FROM schema_migrations ORDER BY version");
      expect(after.rows).toEqual(before.rows);
    } finally {
      client.close();
    }
  });

  test("rejects a conflicting local v104 identity without changing either legacy entry", async () => {
    const client = await createHistoricalLocal104105Db();
    try {
      await client.execute("UPDATE schema_migrations SET name='unexpected local v104' WHERE version=104");
      const before = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version BETWEEN 104 AND 107 ORDER BY version");
      await expect(reconcile(client)).rejects.toThrow("Migration history conflict at v104");
      const after = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version BETWEEN 104 AND 107 ORDER BY version");
      expect(after.rows).toEqual(before.rows);
    } finally {
      client.close();
    }
  });

  test("rejects local summary history when its applied summary evidence is missing", async () => {
    const client = await createHistoricalLocal104105Db();
    try {
      await client.execute("DELETE FROM dashboard_summary_state WHERE session_id=1");
      const before = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version BETWEEN 104 AND 107 ORDER BY version");
      await expect(reconcile(client)).rejects.toThrow("RaceRoom summary state is missing for session 1");
      const after = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version BETWEEN 104 AND 107 ORDER BY version");
      expect(after.rows).toEqual(before.rows);
    } finally {
      client.close();
    }
  });

  test("rejects duplicate provenance history across local v104 and historical v92", async () => {
    const client = newClient();
    try {
      await bootstrap(client);
      await runMigrations(client, 91);
      await client.execute("ALTER TABLE laps ADD COLUMN timing_source TEXT");
      await client.execute(`INSERT INTO schema_migrations (version, name, applied_at) VALUES
        (92, 'lap timing provenance', 'historical-time'),
        (104, 'lap timing provenance', 'local-time')`);
      const before = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version IN (92,104,105) ORDER BY version");
      await expect(reconcile(client)).rejects.toThrow("Ambiguous migration history for \"lap timing provenance\"");
      const after = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version IN (92,104,105) ORDER BY version");
      expect(after.rows).toEqual(before.rows);
    } finally {
      client.close();
    }
  });

  test("rolls back the entire local v104/v105 relocation when the second source delete fails", async () => {
    const client = await createHistoricalLocal104105Db();
    try {
      await client.execute(`CREATE TRIGGER reject_local_summary_history_delete BEFORE DELETE ON schema_migrations
        WHEN OLD.version = 105 BEGIN SELECT RAISE(ABORT, 'injected local summary relocation failure'); END`);
      const before = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version BETWEEN 104 AND 107 ORDER BY version");
      await expect(reconcile(client)).rejects.toThrow("injected local summary relocation failure");
      const after = await client.execute("SELECT version, name, applied_at FROM schema_migrations WHERE version BETWEEN 104 AND 107 ORDER BY version");
      expect(after.rows).toEqual(before.rows);
    } finally {
      client.close();
    }
  });

  test("actual startup can commit an earlier known relocation before rejecting unknown history", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "raceiq-c6c-startup-history-"));
    const databasePath = join(dataDir, "test.db");
    const seed = createClient({ url: `file:${databasePath}` });
    try {
      await seed.execute(`CREATE TABLE schema_migrations (
        version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`);
      await seed.execute("CREATE TABLE startup_sentinel (value TEXT NOT NULL)");
      await seed.execute("INSERT INTO startup_sentinel (value) VALUES ('preserve')");
      await seed.execute(`INSERT INTO schema_migrations (version, name, applied_at) VALUES
        (76, 'persist archival recording frequency caps', 'older-time'),
        (92, 'lap timing provenance', 'race-room-time'),
        (999, 'unknown future migration', 'unknown-time')`);
    } finally {
      seed.close();
    }

    const root = resolve(import.meta.dir, "../../../../../..");
    const child = Bun.spawn([process.execPath, "--eval", `
      import { DB_PATH, closeDb } from "./packages/db/index";
      import { initDb } from "./packages/db/init";
      console.log("startup-db-path", DB_PATH);
      try { await initDb(); process.exitCode = 0; }
      catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 17; }
      finally { closeDb(); }
    `], {
      cwd: root,
      env: { ...process.env, DATA_DIR: dataDir, RACEIQ_TEST_MODE: "1", DB_IN_MEMORY: "0" },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);

    const inspect = createClient({ url: `file:${databasePath}` });
    try {
      const ledger = await inspect.execute("SELECT version, name, applied_at FROM schema_migrations ORDER BY version");
      const schema = await inspect.execute("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name");
      if (exitCode !== 17) throw new Error(`Startup child exited ${exitCode}\n${stdout}\n${stderr}`);
      expect(`${stdout}\n${stderr}`).toContain("Migration history conflict at v999");
      expect(ledger.rows.map((row) => ({ version: Number(row.version), name: String(row.name), applied_at: String(row.applied_at) })))
        .toEqual([
          { version: 81, name: "persist archival recording frequency caps", applied_at: "older-time" },
          { version: 92, name: "lap timing provenance", applied_at: "race-room-time" },
          { version: 999, name: "unknown future migration", applied_at: "unknown-time" },
        ]);
      expect(schema.rows.map((row) => ({ type: String(row.type), name: String(row.name), sql: String(row.sql) })))
        .toEqual([
          { type: "table", name: "schema_migrations", sql: expect.any(String) },
          { type: "table", name: "startup_sentinel", sql: expect.any(String) },
        ]);
    } finally {
      inspect.close();
      Bun.gc(true);
      await Bun.sleep(50);
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  test("rejects missing timing_source instead of reconciling an unproven schema", async () => {
    const client = await newClient();
    try {
      await bootstrap(client);
      await client.execute("CREATE TABLE laps (id INTEGER PRIMARY KEY)");
      await client.execute("INSERT INTO schema_migrations (version, name, applied_at) VALUES (92, ?, 'old')", [raceRoomHistory.name]);
      await expect(reconcile(client)).rejects.toThrow("expected laps.timing_source to exist");
      const rows = await client.execute("SELECT version, name FROM schema_migrations");
      expect(rows.rows.map((row) => ({ version: Number(row.version), name: String(row.name) })))
        .toEqual([{ version: 92, name: raceRoomHistory.name }]);
    } finally {
      client.close();
    }
  });

  test("rejects duplicate historical identities and occupied target versions", async () => {
    const duplicate = await newClient();
    try {
      await bootstrap(duplicate);
      await duplicate.execute("CREATE TABLE laps (id INTEGER PRIMARY KEY, timing_source TEXT)");
      await duplicate.execute("INSERT INTO schema_migrations (version, name) VALUES (92, ?), (93, ?)", [
        raceRoomHistory.name,
        raceRoomHistory.name,
      ]);
      await expect(reconcileMigrationHistory(duplicate, [{ ...raceRoomHistory, oldVersions: [92, 93] }], migrations))
        .rejects.toThrow("Ambiguous migration history");
      expect((await duplicate.execute("SELECT version FROM schema_migrations ORDER BY version")).rows.map((row) => Number(row.version)))
        .toEqual([92, 93]);
    } finally {
      duplicate.close();
    }

    const collision = await newClient();
    try {
      await bootstrap(collision);
      await collision.execute("CREATE TABLE laps (id INTEGER PRIMARY KEY, timing_source TEXT)");
      await collision.execute("INSERT INTO schema_migrations (version, name) VALUES (92, ?), (106, 'unrelated v106')", [raceRoomHistory.name]);
      await expect(reconcile(collision)).rejects.toThrow("Migration history conflict at v106");
      expect((await collision.execute("SELECT version, name FROM schema_migrations ORDER BY version")).rows
        .map((row) => ({ version: Number(row.version), name: String(row.name) })))
        .toEqual([
          { version: 92, name: raceRoomHistory.name },
          { version: 106, name: "unrelated v106" },
        ]);
    } finally {
      collision.close();
    }
  });

  test("rolls back all relocations if a later relocation fails", async () => {
    const client = await createHistoricalRaceRoomDb();
    try {
      await client.execute("INSERT INTO schema_migrations (version, name, applied_at) VALUES (108, 'earlier known identity', 'earlier-time')");
      await client.execute(`CREATE TRIGGER reject_rr_history_delete BEFORE DELETE ON schema_migrations
        WHEN OLD.version = 92 BEGIN SELECT RAISE(ABORT, 'injected history relocation failure'); END`);
      const testMigrations = [...migrations, { version: 110, name: "earlier known identity", sql: [] }];
      await expect(reconcileMigrationHistory(client, [
        { name: "earlier known identity", oldVersions: [108], version: 110 },
        raceRoomHistory,
      ], testMigrations)).rejects.toThrow("injected history relocation failure");
      const rows = await client.execute("SELECT version, name FROM schema_migrations WHERE version IN (92,106,108,110) ORDER BY version");
      expect(rows.rows.map((row) => ({ version: Number(row.version), name: String(row.name) }))).toEqual([
        { version: 92, name: "lap timing provenance" },
        { version: 108, name: "earlier known identity" },
      ]);
    } finally {
      client.close();
    }
  });
});
