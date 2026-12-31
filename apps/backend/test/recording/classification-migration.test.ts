import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import Database from "libsql";
import { cp, mkdtemp, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import dgram from "node:dgram";
import { ROOT, type UpgradeServer } from "../support/upgrade/upgrade-server";
import { readZip } from "@raceiq/backend-core/archive/bounded-unzip";
import { encodeMotecSourceArchive } from "@raceiq/backend-core/motec/source-archive";
import { removeProcessDirectory } from "../support/upgrade/process";
import { openUpgrade, settled, status } from "../support/upgrade/classification-migration";
import { cloneBaseline, importCurrentAcc, prepareBaselines, preservedLaps, removeBaselines, sourceChecksums } from "../support/upgrade/classification-baselines";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) await removeProcessDirectory(directory);
}, 60_000);
let currentAcc: Awaited<ReturnType<typeof importCurrentAcc>>;
beforeAll(async () => {
  [currentAcc] = await Promise.all([importCurrentAcc(), prepareBaselines("acc")]);
}, 120_000);
afterAll(removeBaselines);

test("historical MoTeC imports remain unchanged and outside classification inventory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-motec-exempt-"));
  const dataDir = join(directory, "data");
  let server: UpgradeServer | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await cloneBaseline("acc", dataDir);
    const members = await readZip(await Bun.file(join(ROOT, "packages/test-fixtures/artifacts/motec/acc-barcelona-porsche-992.zip")).bytes());
    const ld = Object.entries(members).find(([name]) => name.endsWith(".ld"))?.[1];
    const ldx = Object.entries(members).find(([name]) => name.endsWith(".ldx"))?.[1];
    if (!ld || !ldx) throw new Error("Missing approved MoTeC fixture members");
    const archive = join(dataDir, "sessions", "acc", "own", "unchanged.motec.zip");
    await Bun.write(archive, await encodeMotecSourceArchive(ld, ldx));
    const checksum = Bun.hash(await Bun.file(archive).bytes());
    database = new Database(join(dataDir, "app.db"));
    const sessionId = Number(database.prepare(
      "INSERT INTO sessions(car_id,track_id,car_ordinal,track_ordinal,game_id,source,raw_file,ownership) VALUES('33','8',33,8,'acc','motec',?,'mine')",
    ).run(archive).lastInsertRowid);
    const lapId = Number(database.prepare(
      "INSERT INTO laps(session_id,lap_number,lap_time,is_valid,invalid_reason,raw_byte_offset,raw_frame_count,notes,profile_id) VALUES(?,1,102,0,'outlap',0,6164,'keep imported notes',1)",
    ).run(sessionId).lastInsertRowid);
    const before = database.prepare("SELECT * FROM laps WHERE id=?").all(lapId)[0] as Record<string, unknown>;
    const running = await openUpgrade(dataDir);
    server = running.server;
    const final = await settled(running.address);
    expect(final.completed).toBeGreaterThan(0);
    const after = database.prepare(`SELECT ${Object.keys(before).map((name) => `"${name}"`).join(",")},classification FROM laps WHERE id=?`).all(lapId)[0] as Record<string, unknown>;
    const { classification, capture_chunk_id: _chunk, source_frame_start: _start, source_frame_count: _count,
      tyre_compound: _tyreCompound, native_sector_times: _nativeSectorTimes, experiment_run_id: experimentRunId, experiment_outing: _experimentOuting,
      timing_source: timingSource, ...rest } = after;
    const preserved = Object.fromEntries(Object.entries(rest).filter(([column]) => column in before));
    expect(experimentRunId).toBeNull();
    expect(timingSource).toBeNull();
    expect(classification).toBeNull();
    expect(preserved).toEqual(before);
    expect(Bun.hash(await Bun.file(archive).bytes())).toBe(checksum);
    expect(database.prepare("SELECT recording_id FROM classification_migration_recordings WHERE source_key=?").all(`file:${archive}`)).toEqual([]);
    expect(database.prepare("SELECT COUNT(*) count FROM classification_migration_recordings").get()).toMatchObject({ count: final.total });
  } finally {
    await server?.stop();
    database?.close();
    temporaryDirectories.push(directory);
  }
}, 240_000);

test("normal boot classifies historical recordings in place and skips completed work after restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-normal-"));
  const dataDir = join(directory, "data");
  let server: UpgradeServer | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await cloneBaseline("acc", dataDir);
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000; UPDATE laps SET notes='migration invariant', is_favorite=1;");
    database.exec(`INSERT INTO experiments(id,game_id,name) VALUES(9001,'acc','Migration invariant');
      INSERT INTO experiment_versions(id,experiment_id,version,label) VALUES(9001,9001,1,'Preserved arm');
      UPDATE laps SET experiment_id=9001,experiment_version_id=9001,experiment_excluded=1,experiment_excluded_source='manual';`);
    database.exec("UPDATE laps SET is_valid=0,invalid_reason=CASE lap_number WHEN 1 THEN 'inlap' WHEN 2 THEN 'manually invalid' WHEN 3 THEN 'outlap' ELSE invalid_reason END WHERE lap_number IN (1,2,3)");
    expect(database.prepare("SELECT lap_number,is_valid,invalid_reason FROM laps WHERE lap_number IN (1,3) ORDER BY lap_number").all()).toEqual([
      { lap_number: 1, is_valid: 0, invalid_reason: "inlap" },
      { lap_number: 3, is_valid: 0, invalid_reason: "outlap" },
    ]);
    const original = preservedLaps(database);
    const originalBytes = await sourceChecksums(database);
    expect(original.length).toBeGreaterThan(0);
    let running = await openUpgrade(dataDir);
    server = running.server;
    const first = await settled(running.address);
    expect(first.completed).toBeGreaterThan(0);
    expect(first.failed).toBe(0);
    expect(first.aggregatesPending).toBe(false);
    expect(preservedLaps(database)).toEqual(original);
    expect(database.prepare("SELECT id FROM laps WHERE classification IS NULL").all()).toEqual([]);
    expect(database.prepare("SELECT lap_number,classification FROM laps ORDER BY lap_number").all()).toEqual(currentAcc.classifications);
    expect(database.prepare("SELECT lap_number,is_valid,invalid_reason FROM laps ORDER BY lap_number").all()).toEqual([
      { lap_number: 1, is_valid: 1, invalid_reason: null },
      { lap_number: 2, is_valid: 0, invalid_reason: "manually invalid" },
      { lap_number: 3, is_valid: 0, invalid_reason: "game reported invalid" },
    ]);
    const attempts = database.prepare("SELECT recording_id,attempt,state FROM classification_migration_recordings ORDER BY recording_id").all();
    await server.stop();
    running = await openUpgrade(dataDir);
    server = running.server;
    const second = await settled(running.address);
    expect(second.completed).toBe(first.completed);
    expect(database.prepare("SELECT recording_id,attempt,state FROM classification_migration_recordings ORDER BY recording_id").all()).toEqual(attempts);
    expect(preservedLaps(database)).toEqual(original);
    expect(await sourceChecksums(database)).toEqual(originalBytes);
    expect(database.prepare("SELECT lap_number,is_valid,invalid_reason FROM laps ORDER BY lap_number").all()).toEqual([
      { lap_number: 1, is_valid: 1, invalid_reason: null },
      { lap_number: 2, is_valid: 0, invalid_reason: "manually invalid" },
      { lap_number: 3, is_valid: 0, invalid_reason: "game reported invalid" },
    ]);
  } finally {
    await server?.stop();
    database?.close();
    temporaryDirectories.push(directory);
  }
}, 240_000);

test("missing source completes with limitations without retries or metadata loss; feature Retry durably requeues", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-missing-"));
  const dataDir = join(directory, "data");
  let server: UpgradeServer | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await cloneBaseline("acc", dataDir);
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    const source = database.prepare("SELECT raw_file FROM sessions WHERE EXISTS(SELECT 1 FROM laps WHERE laps.session_id=sessions.id) ORDER BY id LIMIT 1").get() as { raw_file: string };
    const repairBackup = join(directory, "repair-backup.bin");
    await cp(source.raw_file, repairBackup);
    const missing = join(directory, "missing.bin");
    database.prepare("UPDATE sessions SET raw_file=? WHERE raw_file=?").run(missing, source.raw_file);
    database.exec("UPDATE laps SET is_valid=0,invalid_reason='outlap' WHERE id=(SELECT MIN(id) FROM laps)");
    const originalLaps = preservedLaps(database);
    const running = await openUpgrade(dataDir);
    server = running.server;
    const first = await settled(running.address);
    expect(first.status).toBe("complete");
    expect(first.limited).toBeGreaterThan(0);
    expect(first.failed).toBe(0);
    expect(database.prepare("SELECT classification,is_valid,invalid_reason FROM laps ORDER BY id LIMIT 1").get()).toMatchObject({ classification: "out_lap", is_valid: 0, invalid_reason: "outlap" });
    const response = await fetch(`${running.address}/api/sessions/classification-migration-recordings?limit=100`);
    expect(response.status).toBe(200);
    const list = await response.json() as { recordings: Array<{ recordingId: string; reason: string; retryable: boolean }> };
    const unresolved = list.recordings.find((recording) => recording.reason === "missing_source");
    expect(unresolved).toMatchObject({ reason: "missing_source", retryable: true });
    expect(JSON.stringify(list)).not.toContain(missing);
    expect((await fetch(`${running.address}/api/sessions/classification-migration-recordings?limit=0`)).status).toBe(400);
    expect((await fetch(`${running.address}/api/sessions/classification-migration-recordings?limit=101`)).status).toBe(400);
    expect((await fetch(`${running.address}/api/sessions/classification-migration-retry`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: running.address },
      body: JSON.stringify({ recordingId: "unknown-recording" }),
    })).status).toBe(404);
    const id = unresolved!.recordingId;
    const attempt = database.prepare("SELECT attempt FROM classification_migration_recordings WHERE recording_id=?").get(id) as { attempt: number };
    await server.stop();
    const restarted = await openUpgrade(dataDir);
    server = restarted.server;
    await settled(restarted.address);
    expect(database.prepare("SELECT attempt FROM classification_migration_recordings WHERE recording_id=?").get(id)).toMatchObject({ attempt: attempt.attempt });
    // Repair bytes at the same historical source path without invoking manual reprocess.
    await cp(repairBackup, missing);
    const retry = await fetch(`${restarted.address}/api/sessions/classification-migration-retry`, {
      method: "POST", headers: { "Content-Type": "application/json", Origin: restarted.address },
      body: JSON.stringify({ recordingId: id }),
    });
    expect(retry.status).toBe(202);
    const repaired = await settled(restarted.address);
    expect(repaired.completed).toBeGreaterThan(0);
    expect(database.prepare("SELECT state,reason FROM classification_migration_recordings WHERE recording_id=?").get(id)).toMatchObject({ state: "completed", reason: null });
    expect(database.prepare("SELECT id FROM laps WHERE classification IS NULL").all()).toEqual([]);
    expect(preservedLaps(database)).toEqual(originalLaps);
  } finally {
    await server?.stop();
    database?.close();
    temporaryDirectories.push(directory);
  }
}, 240_000);

test("idle inventory reconciliation tracks replacement and deleted source groups", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-inventory-"));
  const dataDir = join(directory, "data");
  let server: UpgradeServer | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await cloneBaseline("acc", dataDir);
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    database.close();
    database = undefined;
    const running = await openUpgrade(dataDir);
    server = running.server;
    await settled(running.address);
    database = new Database(join(dataDir, "app.db"));
    const recordings = async () => {
      const response = await fetch(`${running.address}/api/sessions/classification-migration-recordings?limit=100`);
      if (!response.ok) throw new Error(`Migration recordings ${response.status}: ${await response.text()}`);
      return (await response.json()) as { recordings: Array<{ recordingId: string }> };
    };
    const before = await recordings();
    const sessionRows = database.prepare("SELECT id,raw_file FROM sessions WHERE raw_file IS NOT NULL ORDER BY id").all() as Array<{ id: number; raw_file: string }>;
    expect(sessionRows.length).toBeGreaterThan(0);
    const originalSource = sessionRows[0]!.raw_file;
    const replacement = join(directory, "replacement-source.bin");
    await cp(originalSource, replacement);
    database.prepare("UPDATE sessions SET raw_file=? WHERE id=?").run(replacement, sessionRows[0]!.id);
    const deadline = Date.now() + 30_000;
    let afterReplacement = await recordings();
    // Worker runs in separate process; wait for observable inventory revision instead of fake timers.
    while (afterReplacement.recordings.map(({ recordingId }) => recordingId).join(",") ===
      before.recordings.map(({ recordingId }) => recordingId).join(",")) {
      if (Date.now() >= deadline) throw new Error("Replacement source inventory did not reconcile");
      await Bun.sleep(100);
      afterReplacement = await recordings();
    }
    expect(await Bun.file(replacement).exists()).toBe(true);
    expect(afterReplacement.recordings).not.toEqual(before.recordings);
    const sessionIds = sessionRows.map(({ id }) => id);
    const placeholders = sessionIds.map(() => "?").join(",");
    database.prepare(`DELETE FROM laps WHERE session_id IN (${placeholders})`).run(...sessionIds);
    database.prepare(`DELETE FROM sessions WHERE id IN (${placeholders})`).run(...sessionIds);
    let afterDeletion = await recordings();
    while (afterDeletion.recordings.length !== 0) {
      if (Date.now() >= deadline) throw new Error("Deleted source inventory did not reconcile");
      await Bun.sleep(100);
      afterDeletion = await recordings();
    }
    expect(database.prepare("SELECT COUNT(*) AS count FROM sessions WHERE raw_file IS NOT NULL").get()).toMatchObject({ count: 0 });
    await unlink(replacement);
  } finally {
    await server?.stop();
    database?.close();
    temporaryDirectories.push(directory);
  }
}, 240_000);
