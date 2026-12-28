import { afterEach, expect, test } from "bun:test";
import Database from "libsql";
import dgram from "node:dgram";
import { LAP_DETECTOR_AC_EVO_ID } from "@raceiq/game-ac-evo/lap-detector";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { migrations } from "@raceiq/db/migrations";
import { ROOT } from "../support/upgrade/upgrade-server";
import { COMPLETE, DEFERRED, command, environment, removeTemporaryDirectories, reportUnfinished, startBranch, temporaryDirectories, type StartupBackend } from "../support/upgrade/startup-backend";

const LIBSQL_CLIENT_MODULE_URL = pathToFileURL(Bun.resolveSync("@libsql/client/sqlite3", import.meta.dir)).href;

afterEach(removeTemporaryDirectories, 60_000);
afterEach(reportUnfinished);

test("startup replay and cleanup skip sessions created after boot", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "raceiq-startup-session-fence-"));
  const dataDir = join(temporary, "data");
  mkdirSync(dataDir);
  let backend: StartupBackend | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await command([process.execPath, "--eval", `
      import { closeDb } from "./packages/db/index";
      import { initDb } from "./packages/db/init";
      await initDb();
      closeDb();
    `], ROOT, environment(dataDir));
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    const insert = database.prepare(`
      INSERT INTO sessions(game_id,car_id,track_id,lap_detector_version,capture_format_version,raw_file)
      VALUES('ac-evo','Test car','Test track',?,1,?)
    `);
    const historical = insert.run(LAP_DETECTOR_AC_EVO_ID, null).lastInsertRowid;

    backend = startBranch(dataDir, "replay-stale");
    await backend.waitFor("[E2E] Stage entered: replay-stale");
    const newEmpty = insert.run(LAP_DETECTOR_AC_EVO_ID, null).lastInsertRowid;
    const newUnfinalized = insert.run(null, join(dataDir, "capture-not-finalized.bin")).lastInsertRowid;
    await backend.releaseStage();
    await backend.ready();
    await backend.waitFor(COMPLETE);

    const findSession = database.prepare("SELECT lap_detector_version FROM sessions WHERE id=?");
    expect(findSession.get(historical)).toBeUndefined();
    expect(findSession.get(newEmpty)).toMatchObject({ lap_detector_version: LAP_DETECTOR_AC_EVO_ID });
    expect(findSession.get(newUnfinalized)).toMatchObject({ lap_detector_version: null });
  } finally {
    await backend?.stop();
    database?.close();
    temporaryDirectories.push(temporary);
  }
}, 60_000);

test("stop drains a paused startup stage and suppresses every successor", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "raceiq-startup-stop-"));
  const dataDir = join(temporary, "data");
  mkdirSync(dataDir);
  let backend: StartupBackend | undefined;
  try {
    backend = startBranch(dataDir, "replay-stale");
    await backend.waitFor("[E2E] Stage entered: replay-stale");
    expect((await backend.request("/api/storage/layout-migration")).status).toBe(200);
    await Promise.all([backend.stop(), backend.stop()]);
    expect(backend.output()).not.toContain("[StartupWorker] Starting dashboard processor");
    expect(backend.output()).not.toContain("Shutdown grace expired");
  } finally {
    await backend?.stop();
    temporaryDirectories.push(temporary);
  }
}, 60_000);

test("sessions without a capture are left as they are across real backend restarts", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "raceiq-startup-terminal-"));
  const dataDir = join(temporary, "data");
  mkdirSync(dataDir);
  let backend: StartupBackend | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await command([process.execPath, "--eval", `
      import { closeDb } from "./packages/db/index";
      import { initDb } from "./packages/db/init";
      await initDb();
      closeDb();
    `], ROOT, environment(dataDir));
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    const insert = database.prepare("INSERT INTO sessions(game_id,car_id,track_id,session_type,lap_detector_version,capture_format_version) VALUES('ac-evo','Test car',?, ?, ?,1)");
    for (const sessionType of ["race", "practice"]) {
      const sessionId = insert.run('["Nurburgring","Touristenfahrten"]', sessionType, LAP_DETECTOR_AC_EVO_ID).lastInsertRowid;
      database.prepare("INSERT INTO laps(session_id,lap_number,lap_time) VALUES(?,1,100)").run(sessionId);
    }
    backend = startBranch(dataDir);
    await backend.ready();
    await backend.waitFor("[StartupWorker] Starting dashboard processor");
    await backend.stop();
    backend = undefined;
    const terminal = database.prepare("SELECT session_id,session_type,outcome_status,processor_version,updated_at FROM session_results ORDER BY session_id").all();
    expect(terminal).toEqual([]);
    expect(database.prepare("SELECT session_id,lap_number,lap_time FROM laps ORDER BY session_id").all()).toHaveLength(2);
    database.exec(`
      CREATE TRIGGER reject_completed_result_insert BEFORE INSERT ON session_results BEGIN SELECT RAISE(ABORT,'completed result replayed'); END;
      CREATE TRIGGER reject_completed_result_update BEFORE UPDATE ON session_results BEGIN SELECT RAISE(ABORT,'completed result replayed'); END;
    `);
    backend = startBranch(dataDir);
    await backend.ready();
    await backend.waitFor("[StartupWorker] Starting dashboard processor");
    expect((await backend.request("/api/storage/layout-migration")).status).toBe(200);
    expect(database.prepare("SELECT session_id,session_type,outcome_status,processor_version,updated_at FROM session_results ORDER BY session_id").all()).toEqual(terminal);
    expect(backend.output()).not.toContain("completed result replayed");
  } finally {
    await backend?.stop();
    database?.close();
    database = undefined;
    temporaryDirectories.push(temporary);
  }
}, 120_000);

for (const journalState of ["unfinished", "malformed", "unreadable"] as const) {
  test(`${journalState} layout journal blocks startup with zero legacy files`, async () => {
    const temporary = mkdtempSync(join(tmpdir(), "raceiq-startup-journal-"));
    const dataDir = join(temporary, "data");
    mkdirSync(dataDir);
    let backend: StartupBackend | undefined;
    try {
      await command([process.execPath, "--eval", `
        import { client } from "./packages/db/index";
        import { initDb } from "./packages/db/init";
        await initDb();
        await client.close();
      `], ROOT, environment(dataDir));
      const root = join(dataDir, "sessions");
      mkdirSync(root, { recursive: true });
      const journalPath = join(dataDir, "recording-layout-migration.json");
      const journal = journalState === "malformed" ? "{invalid" : JSON.stringify({
        version: 1, root, destination: root, phase: "relocating", entries: [],
        progress: { status: "running", done: 0, total: 0, migrated: 0, failed: 0, error: null },
      });
      // A directory is unreadable for root too; CI runs as root, which ignores file permissions.
      if (journalState === "unreadable") mkdirSync(journalPath);
      else writeFileSync(journalPath, journal);
      backend = startBranch(dataDir);
      await backend.waitFor(DEFERRED);
      const response = await backend.request("/api/storage/layout-migration");
      expect(response.status).toBe(200);
      const status = await response.json() as { fileCount: number; progress: { status: string; error: string } };
      expect(status.fileCount).toBe(0);
      expect(status.progress.status).toBe("error");
      if (journalState !== "unreadable") expect(readFileSync(journalPath, "utf8")).toBe(journal);
      expect(backend.output()).not.toContain(COMPLETE);
      expect(backend.output()).not.toContain("[StartupWorker] Starting dashboard processor");
      if (journalState === "unfinished") {
        expect(await backend.organize()).toBe("success");
        await backend.ready();
        await backend.waitFor("[StartupWorker] Starting dashboard processor");
        expect(() => readFileSync(journalPath)).toThrow();
        expect(backend.output().split("[StartupWorker] Starting dashboard processor")).toHaveLength(2);
      } else {
        const retry = await backend.request("/api/storage/layout-migration", {
          method: "POST", headers: { "content-type": "application/json" }, body: "{}",
        });
        expect(retry.status).toBe(500);
        if (journalState === "unreadable") expect(() => readFileSync(journalPath)).toThrow("EISDIR");
        else expect(readFileSync(journalPath, "utf8")).toBe(journal);
      }
    } finally {
      await backend?.stop();
      temporaryDirectories.push(temporary);
    }
  }, 60_000);
}

for (const history of ["v75", "upstream-v76", "frequency-v76", "frequency-v77", "upstream-v80", "upstream-v81", "conflicting-v81"] as const) {
  test(`recording frequency migration upgrades ${history} through production initialization`, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "raceiq-frequency-upgrade-"));
    let database: InstanceType<typeof Database> | undefined;
    try {
      await command([process.execPath, "--eval", `
        import { createClient } from ${JSON.stringify(LIBSQL_CLIENT_MODULE_URL)};
        import { join } from "node:path";
        import { bootstrap, runMigrations } from "./packages/db/test-support/migrations";
        const client = createClient({ url: "file:" + join(process.env.DATA_DIR, "app.db") });
        try {
          await bootstrap(client);
          await runMigrations(client, ${history === "upstream-v81" ? 81 : history === "upstream-v80" ? 80 : 75});
        } finally {
          client.close();
        }
      `], ROOT, environment(dataDir));
      database = new Database(join(dataDir, "app.db"));
      database.exec(`
        INSERT INTO sessions (game_id, lap_detector_version)
        VALUES ('ac-evo', 'stored-evo-detector'), ('iracing', 'stored-iracing-detector');
      `);
      if (history === "upstream-v81") {
        database.exec("UPDATE sessions SET downsampled_frequency_hz = 50");
      }
      if (history === "upstream-v76") {
        database.exec(`
          UPDATE sessions SET lap_detector_version = NULL WHERE game_id = 'ac-evo';
          INSERT INTO schema_migrations (version, name)
          VALUES (76, 'reconcile all AC Evo recordings to discover Tourist layouts');
          UPDATE sessions SET lap_detector_version = 'stored-evo-detector' WHERE game_id = 'ac-evo';
        `);
      } else if (history === "frequency-v76" || history === "frequency-v77" || history === "conflicting-v81") {
        database.exec(`
          ALTER TABLE sessions ADD COLUMN downsampled_frequency_hz INTEGER;
          UPDATE sessions SET downsampled_frequency_hz = 50;
          INSERT INTO schema_migrations (version, name, applied_at)
          VALUES (${history === "frequency-v77" ? 77 : 76}, 'persist archival recording frequency caps', '2026-10-01 12:00:00');
        `);
        if (history === "frequency-v77") {
          database.exec("INSERT INTO schema_migrations (version, name) VALUES (76, 'reconcile all AC Evo recordings to discover Tourist layouts')");
        }
        if (history === "conflicting-v81") {
          database.exec("INSERT INTO schema_migrations (version, name) VALUES (81, 'unknown migration')");
        }
      }
      database.close();
      database = undefined;
      const initializeArgs = [process.execPath, "--eval", `
        import { client } from "./packages/db/index";
        import { initDb } from "./packages/db/init";
        try { await initDb(); } finally { client.close(); }
      `];
      if (history === "conflicting-v81") {
        await expect(command(initializeArgs, ROOT, environment(dataDir))).rejects.toThrow("Recording frequency migration conflicts with the recorded database history");
      } else {
        await command(initializeArgs, ROOT, environment(dataDir));
        await command(initializeArgs, ROOT, environment(dataDir)); // Verify repeated startup is safe.
      }
      database = new Database(join(dataDir, "app.db"));
      const rows = database.prepare("SELECT game_id, lap_detector_version FROM sessions ORDER BY id").all();
      expect(rows).toEqual([
        { game_id: "ac-evo", lap_detector_version: history === "v75" || history === "frequency-v76" ? null : "stored-evo-detector" },
        { game_id: "iracing", lap_detector_version: "stored-iracing-detector" },
      ]);
      const ledger = database.prepare("SELECT version, name FROM schema_migrations WHERE version >= 76 ORDER BY version").all();
      expect(ledger).toEqual(history === "conflicting-v81" ? [
        { version: 76, name: "persist archival recording frequency caps" },
        { version: 81, name: "unknown migration" },
      ] : migrations.filter((migration) => migration.version >= 76).map(({ version, name }) => ({ version, name })));
      const hasFrequencyCap = history === "frequency-v76" || history === "frequency-v77" || history === "conflicting-v81" || history === "upstream-v81";
      expect(database.prepare("SELECT downsampled_frequency_hz FROM sessions ORDER BY id").all()).toEqual([
        { downsampled_frequency_hz: hasFrequencyCap ? 50 : null },
        { downsampled_frequency_hz: hasFrequencyCap ? 50 : null },
      ]);
      if (history === "frequency-v76" || history === "frequency-v77") {
        expect(database.prepare("SELECT applied_at FROM schema_migrations WHERE version = 81").get()).toMatchObject({
          applied_at: "2026-10-01 12:00:00",
        });
      }
    } finally {
      database?.close();
      database = undefined;
      temporaryDirectories.push(dataDir);
    }
  }, 60_000);
}
