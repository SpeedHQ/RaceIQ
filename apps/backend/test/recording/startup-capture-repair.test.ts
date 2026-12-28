import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import Database from "libsql";
import dgram from "node:dgram";
import { LAP_DETECTOR_AC_EVO_ID } from "@raceiq/game-ac-evo/lap-detector";
import { CLASSIFICATION_MIGRATION_VERSION } from "@raceiq/backend-core/session-capture/classification-migration";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { cloneReleaseData } from "../support/upgrade/clone-release-data";
import { removeProcessDirectory } from "../support/upgrade/process";
import { ROOT } from "../support/upgrade/upgrade-server";
import { command, environment, removeTemporaryDirectories, reportUnfinished, startBranch, temporaryDirectories, type StartupBackend } from "../support/upgrade/startup-backend";

afterEach(removeTemporaryDirectories, 60_000);
afterEach(reportUnfinished);

const imports = {
  acEvo: ["--games=ac-evo", `--fixtures=${join(ROOT, "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz")}`],
  unsplitForza: ["--games=fm-2023"],
} as const;
const imported = new Map<keyof typeof imports, Promise<string>>();
const importDirectories: string[] = [];
beforeAll(async () => {
  await Promise.all([importedCopy("acEvo"), importedCopy("unsplitForza")]);
}, 120_000);
afterAll(async () => {
  for (const directory of importDirectories) await removeProcessDirectory(directory);
});

async function importOnce(name: keyof typeof imports): Promise<string> {
  const temporary = mkdtempSync(join(tmpdir(), "raceiq-upgrade-import-"));
  importDirectories.push(temporary);
  const dataDir = join(temporary, "data");
  await command([process.execPath, "run", "db:seed", ...imports[name]], ROOT, environment(dataDir));
  const database = new Database(join(dataDir, "app.db"));
  try {
    if (name === "unsplitForza") {
      // Seeds publish per-lap splits already; return the recordings to the unsplit legacy state this migration consumes.
      const manifests = database.prepare("SELECT capture_manifest_file AS file FROM sessions").all() as Array<{ file: string }>;
      expect(manifests).toHaveLength(3);
      for (const { file } of manifests) rmSync(dirname(file), { recursive: true, force: true });
      database.exec("UPDATE sessions SET capture_layout_version=NULL, capture_manifest_file=NULL");
    }
    // Queued jobs hold paths of this directory; startup queues them again from the sessions.
    database.exec("DELETE FROM session_capture_split_jobs");
  } finally {
    database.close();
  }
  return dataDir;
}

function importedCopy(name: keyof typeof imports): Promise<string> {
  let source = imported.get(name);
  if (!source) imported.set(name, source = importOnce(name));
  return source;
}

/** Each recording is imported once by the current code; tests change their own copy. */
async function cloneImport(name: keyof typeof imports, dataDir: string): Promise<void> {
  await cloneReleaseData(await importedCopy(name), dataDir);
}

test.each([true, false])("recording splitting completes with UDP conflict %s", async (conflict) => {
  const temporary = mkdtempSync(join(tmpdir(), "raceiq-udp-conflict-"));
  const dataDir = join(temporary, "data");
  const occupied = dgram.createSocket("udp4");
  let backend: StartupBackend | undefined;
  try {
    const listening = Promise.withResolvers<void>();
    occupied.once("error", listening.reject);
    occupied.bind(0, "0.0.0.0", listening.resolve);
    await listening.promise;
    const port = conflict ? occupied.address().port : 0;
    await cloneImport("unsplitForza", dataDir);
    backend = startBranch(dataDir, null, port);
    await backend.waitFor(conflict ? `[UDP] Unable to listen on port ${port};` : "[UDP] Listening on");
    const initial = await backend.request("/api/storage/split-migration");
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({
      sessionCount: 3, progress: { status: "idle", done: 0, total: 3 },
    });
    const confirmed = await backend.request("/api/storage/split-migration", {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    expect(confirmed.status).toBe(202);
    const deadline = Date.now() + 30_000;
    let progress;
    do {
      const response = await backend.request("/api/storage/split-migration");
      expect(response.status).toBe(200);
      progress = await response.json() as { sessionCount: number; progress: { status: string; done: number; total: number; migrated: number; failed: number } };
      if (progress.progress.status !== "running") break;
      // The separate backend process owns the real split-queue timer.
      await Bun.sleep(100);
    } while (Date.now() < deadline);
    expect(progress).toMatchObject({
      sessionCount: 0, progress: { status: "success", done: 3, total: 3, migrated: 3, failed: 0 },
    });
  } finally {
    await backend?.stop();
    occupied.close();
    temporaryDirectories.push(temporary);
  }
}, 60_000);

for (const captureFailure of ["missing", "corrupt"] as const) {
test(`${captureFailure} historical capture preserves pending repairs while HTTP remains available`, async () => {
  const temporary = mkdtempSync(join(tmpdir(), "raceiq-startup-blocked-"));
  const dataDir = join(temporary, "data");
  mkdirSync(dataDir);
  let backend: StartupBackend | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await cloneImport("acEvo", dataDir);
    const corruptCapture = join(temporary, "broken-sparse.bin");
    if (captureFailure === "corrupt") writeFileSync(corruptCapture, Buffer.from([255, 255, 255, 127]));
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    // Keep this broken new capture outside the historical classification inventory.
    database.prepare("UPDATE classification_migration_meta SET version=?,cutoff_session_id=0").run(CLASSIFICATION_MIGRATION_VERSION);
    const previousFiles = database.prepare("SELECT DISTINCT raw_file FROM sessions").all() as Array<{ raw_file: string }>;
    const originalCapture = readFileSync(previousFiles[0]!.raw_file);
    database.exec("UPDATE sessions SET notes='preserve repair annotation', is_favorite=1");
    const history = database.prepare("SELECT id,session_id,lap_time FROM laps ORDER BY id").all();
    expect(history).toHaveLength(4);
    for (const recording of previousFiles) rmSync(recording.raw_file, { force: true });
    database.prepare("UPDATE sessions SET raw_file = ?, lap_detector_version = NULL").run(corruptCapture);

    backend = startBranch(dataDir);
    await backend.waitFor("[StartupWorker] Stale session replay failed: Startup reconciliation incomplete:");
    expect(backend.output()).toContain("[Server] HTTP/WS server listening");
    expect((await backend.request("/api/storage/layout-migration")).status).toBe(200);
    expect(database.prepare("SELECT id,session_id,lap_time FROM laps ORDER BY id").all()).toEqual(history);
    const pending = database.prepare("SELECT lap_detector_version,notes,is_favorite,raw_file FROM sessions").all() as Array<{ lap_detector_version: string | null; notes: string; is_favorite: number; raw_file: string }>;
    expect(pending).toHaveLength(1);
    expect(pending.every((row) => row.lap_detector_version === null && row.notes === "preserve repair annotation" && row.is_favorite === 1 && row.raw_file === corruptCapture)).toBe(true);
    expect(backend.output()).not.toContain("[StartupWorker] Starting dashboard processor");
    await backend.stop();
    writeFileSync(corruptCapture, originalCapture);
    backend = startBranch(dataDir);
    await backend.ready();
    await backend.waitFor("[StartupWorker] Starting dashboard processor");
    expect(database.prepare("SELECT id FROM sessions WHERE lap_detector_version IS NULL").all()).toEqual([]);
    expect(database.prepare("SELECT notes,is_favorite FROM sessions").all()).toEqual(pending.map(() => ({ notes: "preserve repair annotation", is_favorite: 1 })));
  } finally {
    await backend?.stop();
    database?.close();
    database = undefined;
    temporaryDirectories.push(temporary);
  }
}, 240_000);
}

test("a detected session whose capture is gone keeps its data and does not block startup", async () => {
  const temporary = mkdtempSync(join(tmpdir(), "raceiq-startup-unreplayable-"));
  const dataDir = join(temporary, "data");
  mkdirSync(dataDir);
  let backend: StartupBackend | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await command([process.execPath, "--eval", `
      import { client } from "./packages/db/index";
      import { initDb } from "./packages/db/init";
      await initDb();
      await client.close();
    `], ROOT, environment(dataDir));
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    database.prepare(`
      INSERT INTO sessions (game_id, car_id, track_id, lap_detector_version, capture_format_version, raw_file)
      VALUES ('ac-evo', 'Test car', '["Nurburgring","Touristenfahrten"]', ?, 1, ?)
    `).run(LAP_DETECTOR_AC_EVO_ID, join(temporary, "deleted-capture.bin"));
    database.exec("INSERT INTO laps (session_id, lap_number, lap_time) VALUES (1, 1, 100)");
    database.prepare("UPDATE classification_migration_meta SET version=?,cutoff_session_id=0").run(CLASSIFICATION_MIGRATION_VERSION);
    backend = startBranch(dataDir);
    await backend.waitFor("[StartupWorker] Starting dashboard processor");
    await backend.stop();
    expect(backend.output()).toContain("[SessionRepair] Session 1 keeps its previous data");
    expect(database.prepare("SELECT lap_number,lap_time FROM laps WHERE session_id=1").all()).toEqual([{ lap_number: 1, lap_time: 100 }]);
    expect(database.prepare("SELECT lap_detector_version FROM sessions WHERE id=1").get()).toMatchObject({ lap_detector_version: LAP_DETECTOR_AC_EVO_ID });
    expect(backend.output()).not.toContain("Shutdown grace expired");
    backend = undefined;
  } finally {
    await backend?.stop();
    database?.close();
    database = undefined;
    temporaryDirectories.push(temporary);
  }
}, 60_000);
