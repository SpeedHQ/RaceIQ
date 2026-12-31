import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import Database from "libsql";
import { mkdir, mkdtemp, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import dgram from "node:dgram";
import { ReplayedUdpDataSource } from "@raceiq/test-support/recordings/replayed-udp-data-source";
import { ROOT, command, startUpgradeServer, upgradeEnvironment, type UpgradeServer } from "../support/upgrade/upgrade-server";
import { removeProcessDirectory } from "../support/upgrade/process";
import { openUpgrade, settled, status } from "../support/upgrade/classification-migration";
import { cloneBaseline, importCurrentAcc, prepareBaselines, preservedLaps, removeBaselines } from "../support/upgrade/classification-baselines";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) await removeProcessDirectory(directory);
}, 60_000);
let currentAcc: Awaited<ReturnType<typeof importCurrentAcc>>;
beforeAll(async () => {
  [currentAcc] = await Promise.all([importCurrentAcc(), prepareBaselines("acc")]);
}, 120_000);
afterAll(removeBaselines);

test("an obsolete terminal failure requeues a newer source revision before reporting its outcome", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-stale-failure-"));
  const dataDir = join(directory, "data");
  const barrierDir = join(directory, "barriers");
  let server: UpgradeServer | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await cloneBaseline("acc", dataDir);
    await mkdir(barrierDir);
    database = new Database(join(dataDir, "app.db"));
    database.exec("UPDATE laps SET raw_frame_count=raw_frame_count+1 WHERE id=(SELECT MIN(id) FROM laps)");
    const source = database.prepare("SELECT raw_file FROM sessions ORDER BY id LIMIT 1").get() as { raw_file: string };
    const original = preservedLaps(database);
    const running = await openUpgrade(dataDir, {
      RACEIQ_E2E: "1",
      RACEIQ_CLASSIFICATION_TEST_BARRIER: "duringDecodeBatch",
      RACEIQ_CLASSIFICATION_TEST_BARRIER_DIR: barrierDir,
    });
    server = running.server;
    const deadline = Date.now() + 180_000;
    // The barrier belongs to a production subprocess; parent fake clocks cannot advance it.
    while (!await Bun.file(join(barrierDir, "duringDecodeBatch.reached")).exists()) {
      if (Date.now() >= deadline) throw new Error(`Decode barrier not reached:\n${server.output}`);
      await Bun.sleep(20);
    }
    await command([process.execPath, "--eval", `
      import { client } from "./packages/db/index";
      import { initDb } from "./packages/db/init";
      import { invalidateClassificationMigrationSource } from "./packages/backend-core/session-capture/classification-migration";
      await initDb();
      await invalidateClassificationMigrationSource(process.argv[1]);
      client.close();
    `, source.raw_file], ROOT, upgradeEnvironment(dataDir));
    expect(database.prepare("SELECT state,source_revision,attempt FROM classification_migration_recordings").get()).toMatchObject({
      state: "running", source_revision: 2, attempt: 0,
    });
    await Bun.write(join(barrierDir, "duringDecodeBatch.release"), "");
    const final = await settled(running.address);
    expect(final.failed).toBe(0);
    expect(final.limited).toBe(1);
    expect(database.prepare("SELECT state,source_revision,attempt,reason FROM classification_migration_recordings").get()).toMatchObject({
      state: "limited", source_revision: 2, attempt: 1, reason: "ambiguous_match",
    });
    expect(preservedLaps(database)).toEqual(original);
  } finally {
    await server?.stop();
    database?.close();
    temporaryDirectories.push(directory);
  }
}, 240_000);

for (const barrier of ["beforeTransaction", "insideTransaction", "afterCommitBeforeAggregates"] as const) {
  test(`SIGKILL at ${barrier} preserves recording atomicity and drains committed aggregate work`, async () => {
    const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-crash-"));
    const dataDir = join(directory, "data");
    const barrierDir = join(directory, "barriers");
    let server: UpgradeServer | undefined;
    let database: InstanceType<typeof Database> | undefined;
    try {
      await cloneBaseline("acc", dataDir);
      await mkdir(barrierDir);
      database = new Database(join(dataDir, "app.db"));
      database.exec("PRAGMA busy_timeout=5000;");
      database.exec("UPDATE laps SET is_valid=0,invalid_reason='outlap' WHERE id=(SELECT id FROM laps WHERE is_valid=1 AND lap_time>0 ORDER BY lap_time LIMIT 1)");
      const quality = database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all();
      const original = preservedLaps(database);
      server = startUpgradeServer(dataDir, {
        RACEIQ_E2E: "1",
        RACEIQ_CLASSIFICATION_TEST_BARRIER: barrier,
        RACEIQ_CLASSIFICATION_TEST_BARRIER_DIR: barrierDir,
      });
      await server.address();
      const deadline = Date.now() + 180_000;
      // This marker is emitted by a separate real process, not an advanceable test clock.
      while (!await Bun.file(join(barrierDir, `${barrier}.reached`)).exists()) {
        if (Date.now() >= deadline) throw new Error(`Missing ${barrier} barrier:\n${server.output}`);
        await Bun.sleep(20);
      }
      await server.stop();
      const committed = database.prepare("SELECT attempt,state FROM classification_migration_recordings ORDER BY recording_id").all() as Array<{ attempt: number; state: string }>;
      expect(committed.length).toBeGreaterThan(0);
      if (barrier === "afterCommitBeforeAggregates") {
        expect(committed.some((recording) => recording.state === "completed")).toBe(true);
        expect(database.prepare("SELECT session_id FROM dashboard_summary_state WHERE metadata_dirty=1 AND source_revision>published_revision").all().length).toBeGreaterThan(0);
        expect(database.prepare("SELECT id FROM laps WHERE classification IS NULL").all()).toEqual([]);
      } else {
        expect(committed.every((recording) => recording.state !== "completed")).toBe(true);
        expect(database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all()).toEqual(quality);
        expect(database.prepare("SELECT classification FROM laps WHERE invalid_reason='outlap'").all()).toEqual([{ classification: "out_lap" }]);
      }
      expect(preservedLaps(database)).toEqual(original);
      const restarted = await openUpgrade(dataDir);
      server = restarted.server;
      const recovered = await settled(restarted.address);
      expect(recovered.completed).toBeGreaterThan(0);
      expect(recovered.failed).toBe(0);
      expect(recovered.aggregatesPending).toBe(false);
      expect(preservedLaps(database)).toEqual(original);
      expect(database.prepare("SELECT session_id FROM dashboard_summary_state WHERE metadata_dirty<>0 OR source_revision<>published_revision").all()).toEqual([]);
      // Laps saved before driver attribution existed count as the driver's own because nothing shows someone else drove.
      const summaries = database.prepare(`SELECT s.session_id,s.best_lap_seconds,e.best,e.attributed_laps FROM dashboard_session_summaries s
        JOIN (SELECT session_id,MIN(CASE WHEN is_valid=1 AND lap_time>0 AND (classification IS NULL OR classification='pace') THEN lap_time END) AS best,
          SUM(driver_attribution IS NOT NULL AND driver_attribution<>'Unknown') AS attributed_laps
          FROM laps GROUP BY session_id) e ON e.session_id=s.session_id`).all() as Array<{ session_id: number; best_lap_seconds: number; best: number; attributed_laps: number }>;
      expect(summaries.length).toBeGreaterThan(0);
      for (const summary of summaries) {
        expect(summary.attributed_laps).toBe(0);
        expect(summary.best_lap_seconds).toBeCloseTo(summary.best, 6);
      }
      if (barrier === "afterCommitBeforeAggregates") {
        expect(database.prepare("SELECT attempt,state FROM classification_migration_recordings ORDER BY recording_id").all()).toEqual(committed);
      }
    } finally {
      await server?.stop();
      database?.close();
      temporaryDirectories.push(directory);
    }
  }, 240_000);
}

test("bounded decoding leaves HTTP, supported imports, and manual processing usable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-concurrent-"));
  const dataDir = join(directory, "data");
  const barrierDir = join(directory, "barriers");
  let server: UpgradeServer | undefined;
  try {
    await cloneBaseline("acc", dataDir);
    await mkdir(barrierDir);
    const running = await openUpgrade(dataDir, {
      RACEIQ_E2E: "1",
      RACEIQ_CLASSIFICATION_TEST_BARRIER: "duringDecodeBatch",
      RACEIQ_CLASSIFICATION_TEST_BARRIER_DIR: barrierDir,
    });
    server = running.server;
    const deadline = Date.now() + 180_000;
    // The barrier belongs to the production worker in another process.
    while (!await Bun.file(join(barrierDir, "duringDecodeBatch.reached")).exists()) {
      if (Date.now() >= deadline) throw new Error(`Decode barrier not reached:\n${server.output}`);
      await Bun.sleep(20);
    }
    const health = await fetch(`${running.address}/api/auth/status`, { signal: AbortSignal.timeout(5000) });
    expect(health.status).toBe(200);
    expect((await status(running.address)).running).toBe(1);
    const body = new FormData();
    body.append("file", Bun.file(currentAcc.rawSource), "current-acc.bin");
    body.append("ownership", "others");
    const imported = await fetch(`${running.address}/api/laps/import`, {
      method: "POST", headers: { Origin: running.address }, body, signal: AbortSignal.timeout(30_000),
    });
    if (!imported.ok) throw new Error(`Concurrent import ${imported.status}: ${await imported.text()}`);
    expect((await imported.json()).imported).toBe(3);
    const database = new Database(join(dataDir, "app.db"));
    const session = database.prepare("SELECT id FROM sessions WHERE id>1 AND EXISTS(SELECT 1 FROM laps WHERE laps.session_id=sessions.id) ORDER BY id DESC LIMIT 1").get() as { id: number };
    database.close();
    const reprocessed = await fetch(`${running.address}/api/sessions/${session.id}/reprocess`, {
      method: "POST", headers: { Origin: running.address }, signal: AbortSignal.timeout(30_000),
    });
    if (!reprocessed.ok) throw new Error(`Concurrent reprocess ${reprocessed.status}: ${await reprocessed.text()}`);
    await Bun.write(join(barrierDir, "duringDecodeBatch.release"), "");
    const final = await settled(running.address);
    expect(final.failed).toBe(0);
    expect(final.aggregatesPending).toBe(false);
    expect(final.completed).toBeGreaterThan(0);
  } finally {
    await server?.stop();
    temporaryDirectories.push(directory);
  }
}, 240_000);

test("live UDP capture starts before paused historical decoding is released", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-live-"));
  const dataDir = join(directory, "data");
  const barrierDir = join(directory, "barriers");
  let server: UpgradeServer | undefined;
  let database: InstanceType<typeof Database> | undefined;
  const reservation = dgram.createSocket("udp4");
  try {
    await new Promise<void>((resolve, reject) => { reservation.once("error", reject); reservation.bind(0, "127.0.0.1", resolve); });
    const bound = reservation.address();
    if (typeof bound === "string") throw new Error("UDP reservation did not bind TCP/IP");
    const udpPort = bound.port;
    await new Promise<void>((resolve) => reservation.close(() => resolve()));
    await cloneBaseline("acc", dataDir);
    await mkdir(barrierDir);
    const settings = await Bun.file(join(dataDir, "settings.json")).json();
    await Bun.write(join(dataDir, "settings.json"), JSON.stringify({ ...settings, recordingDirectory: join(dataDir, "sessions") }));
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    const originalSessions = database.prepare("SELECT COUNT(*) AS count FROM sessions").get() as { count: number };
    const running = await openUpgrade(dataDir, {
      RACEIQ_E2E: "1",
      RACEIQ_UPGRADE_UDP_PORT: String(udpPort),
      RACEIQ_CLASSIFICATION_TEST_BARRIER: "duringDecodeBatch",
      RACEIQ_CLASSIFICATION_TEST_BARRIER_DIR: barrierDir,
    });
    server = running.server;
    await server.udpReady();
    const deadline = Date.now() + 180_000;
    // Observe a separate production worker and OS UDP receive queue, not a fake clock.
    while (!await Bun.file(join(barrierDir, "duringDecodeBatch.reached")).exists()) {
      if (Date.now() >= deadline) throw new Error(`Decode barrier not reached:\n${server.output}`);
      await Bun.sleep(20);
    }
    const source = new ReplayedUdpDataSource(join(ROOT, "packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-53-00-102Z.bin.gz"));
    // This real recording starts in menus; only race-on native packets can create a session.
    const active = source.packets.filter((packet) => packet.readInt32LE(0) === 1).slice(0, 80);
    expect(active).toHaveLength(80);
    const sender = dgram.createSocket("udp4");
    try {
      for (const packet of active) {
        await new Promise<void>((resolve, reject) => sender.send(packet, udpPort, "127.0.0.1", (error) => error ? reject(error) : resolve()));
      }
    } finally {
      sender.close();
    }
    const countSessions = database.prepare("SELECT COUNT(*) AS count FROM sessions WHERE raw_file IS NOT NULL");
    let live = countSessions.get() as { count: number };
    while (live.count <= originalSessions.count) {
      if (Date.now() >= deadline) throw new Error(`Live recorder blocked by backfill:\n${server.output}`);
      await Bun.sleep(20);
      live = countSessions.get() as { count: number };
    }
    expect((await status(running.address)).running).toBe(1);
    await Bun.write(join(barrierDir, "duringDecodeBatch.release"), "");
  } finally {
    try { reservation.close(); } catch { /* Already released before the listener bound. */ }
    await server?.stop();
    database?.close();
    temporaryDirectories.push(directory);
  }
}, 240_000);

test("same-path source replacement discards stale decoding before committing metadata", async () => {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-classification-source-change-"));
  const dataDir = join(directory, "data");
  const barrierDir = join(directory, "barriers");
  let server: UpgradeServer | undefined;
  let database: InstanceType<typeof Database> | undefined;
  try {
    await cloneBaseline("acc", dataDir);
    await mkdir(barrierDir);
    database = new Database(join(dataDir, "app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    const source = database.prepare("SELECT raw_file FROM sessions ORDER BY id LIMIT 1").get() as { raw_file: string };
    const original = preservedLaps(database);
    const quality = database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all();
    const running = await openUpgrade(dataDir, {
      RACEIQ_E2E: "1",
      RACEIQ_CLASSIFICATION_TEST_BARRIER: "duringDecodeBatch",
      RACEIQ_CLASSIFICATION_TEST_BARRIER_DIR: barrierDir,
    });
    server = running.server;
    const deadline = Date.now() + 180_000;
    // Another process owns the decoder and open source descriptor.
    while (!await Bun.file(join(barrierDir, "duringDecodeBatch.reached")).exists()) {
      if (Date.now() >= deadline) throw new Error(`Decode barrier not reached:\n${server.output}`);
      await Bun.sleep(20);
    }
    const replacementBytes = Buffer.from([0, 16, 0, 0, 1, 2, 3]);
    if (process.platform === "win32") {
      // Windows cannot rename over the decoder's open file; change the same source revision in place.
      await writeFile(source.raw_file, replacementBytes);
    } else {
      const replacement = join(directory, "replacement.bin");
      await writeFile(replacement, replacementBytes);
      await rename(replacement, source.raw_file);
    }
    await Bun.write(join(barrierDir, "duringDecodeBatch.release"), "");
    const final = await settled(running.address);
    expect(final.status).toBe("attention");
    expect(final.failed).toBe(1);
    expect(final.completed).toBe(0);
    expect(database.prepare("SELECT attempt,result_revision,reason FROM classification_migration_recordings").get()).toMatchObject({
      attempt: 2, result_revision: 0, reason: "corrupt_source",
    });
    expect(database.prepare("SELECT id FROM laps WHERE classification IS NOT NULL").all()).toEqual([]);
    expect(preservedLaps(database)).toEqual(original);
    expect(database.prepare("SELECT id,is_valid,invalid_reason FROM laps ORDER BY id").all()).toEqual(quality);
  } finally {
    await server?.stop();
    database?.close();
    temporaryDirectories.push(directory);
  }
}, 240_000);
