import { afterEach, expect, test } from "bun:test";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { appendFile, copyFile, mkdir, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import { client } from "@raceiq/db";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { cleanupOrphanSessionFiles } from "@raceiq/backend-core/session-capture/cleanup";
import { isCompactRecording } from "@raceiq/backend-core/session-capture/recording-pass";
import { registerActiveSessionQuery } from "@raceiq/backend-core/session-capture/session-activity";
import { RecordingStorageBusyError } from "@raceiq/backend-core/session-capture/storage-activity";
import { clearCaptureManifestCache } from "@raceiq/backend-core/session-capture/source-loader";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerRaceStrategyFeature } from "@raceiq/race-strategy-core/server";
import { initServerGameAdapters } from "../../../src/games/init";
import { RecordingLeaseClient, RecordingLeaseHost } from "../../../src/runtime/recording-lease-port";
import { startStartupWorker } from "../../../src/runtime/startup-worker";
import { derivedRows, importF1Sessions, readableContent, runPass, storedSession } from "../../support/session-capture/f1-recording";

initGameAdapters();
initServerGameAdapters();
registerRaceStrategyFeature();
registerDriverProfileLapNotifier(() => {});

let recordingActive = false;
registerActiveSessionQuery(() => recordingActive);
afterEach(() => { recordingActive = false; });

/** Lets a recording count as finished long ago. */
async function age(sessionId: number): Promise<void> {
  const lastMonth = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  await utimes((await storedSession(sessionId)).rawFile!, lastMonth, lastMonth);
}

async function importSeparately(count: number): Promise<number[]> {
  const ids: number[] = [];
  while (ids.length < count) ids.push(...await importF1Sessions(1));
  return ids;
}

/** Runs the background worker, with one cleanup sweep after another on this thread, until the work is done. */
async function runWorkerDuringSweeps(isDone: () => Promise<boolean>): Promise<{ sweeps: number }> {
  let sweeps = 0;
  let running = true;
  const sweeping = (async () => {
    while (running) {
      try {
        await cleanupOrphanSessionFiles();
        sweeps++;
      } catch (error) {
        if (!(error instanceof RecordingStorageBusyError)) throw error;
      }
      await Bun.sleep(1);
    }
  })();
  const worker = startStartupWorker(() => {}, () => {}, () => {}, () => {});
  try {
    while (!await isDone()) await Bun.sleep(50);
  } finally {
    running = false;
    await worker.stop();
    await sweeping;
  }
  return { sweeps };
}

/** Sessions of another game whose manifests every sweep reads first, as in a large collection. */
async function addOtherSessions(manifest: string, count: number): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < count; i++) {
    const directory = join(dirname(dirname(dirname(dirname(manifest)))), "acc", "own", `2026-01-01T00-00-00-000Z-${randomUUID()}`);
    await mkdir(directory, { recursive: true });
    const path = join(directory, "capture-manifest.json");
    await copyFile(manifest, path);
    ids.push(Number((await client.execute({
      sql: `INSERT INTO sessions(car_id, track_id, game_id, raw_file, capture_manifest_file, capture_layout_version, lap_detector_version)
        SELECT '1', '1', 'acc', ?, ?, 1, max(lap_detector_version) FROM sessions WHERE game_id='f1-2025' RETURNING id`,
      args: [path, path],
    })).rows[0]!.id));
    await client.execute({ sql: "INSERT INTO laps(session_id, lap_number, lap_time) VALUES(?, 1, 90)", args: [ids.at(-1)!] });
  }
  return ids;
}

test("cleanup sweeps do not take the new lap files of sessions that the app reprocesses after an update", async () => {
  const ids = await importSeparately(4);
  expect(await runPass()).toMatchObject({ compact: ids.length });
  const before = new Map<number, unknown>();
  for (const id of ids) before.set(id, await readableContent(id));
  const old = new Map<number, string>();
  for (const id of ids) old.set(id, (await storedSession(id)).rawFile!);
  const others = await addOtherSessions(old.get(ids[0]!)!, 300);
  const placeholders = ids.map(() => "?").join(",");
  await client.execute({ sql: `UPDATE laps SET raw_frame_count=raw_frame_count-1 WHERE session_id IN (${placeholders})`, args: ids });
  await client.execute({ sql: `UPDATE sessions SET lap_detector_version='older-detector' WHERE id IN (${placeholders})`, args: ids });

  const { sweeps } = await runWorkerDuringSweeps(async () => {
    for (const id of ids) {
      const { rawFile } = await storedSession(id);
      if (rawFile === old.get(id)) return false;
    }
    return true;
  });

  expect(sweeps).toBeGreaterThan(5);
  await cleanupOrphanSessionFiles();
  clearCaptureManifestCache();
  for (const id of ids) {
    expect(await isCompactRecording(await storedSession(id))).toBeTrue();
    expect(Bun.deepEquals(await readableContent(id), before.get(id))).toBeTrue();
  }
  for (const id of [...ids, ...others]) await deleteSession(id);
}, 180_000);

test("the app converts old sessions while one cleanup sweep follows the other", async () => {
  const ids = await importSeparately(3);
  for (const id of ids) await age(id);
  const { sweeps } = await runWorkerDuringSweeps(async () => {
    for (const id of ids) if (!await isCompactRecording(await storedSession(id))) return false;
    return true;
  });
  expect(sweeps).toBeGreaterThan(0);
  for (const id of ids) {
    expect((await readableContent(id)).laps[0]!.telemetry!.length).toBeGreaterThan(1000);
    await deleteSession(id);
  }
}, 60_000);

test("a session whose recording cannot be converted still gets its lap conditions", async () => {
  const [id] = await importF1Sessions(1);
  const { rawFile } = await storedSession(id!);
  await appendFile(rawFile!, Buffer.alloc(7, 1));
  await age(id!);
  const worker = startStartupWorker(() => {}, () => {}, () => {}, () => {});
  try {
    while ((await derivedRows(id!)).conditions.length === 0) await Bun.sleep(50);
  } finally {
    await worker.stop();
  }
  const { rows } = await client.execute({ sql: "SELECT outcome FROM recording_passes WHERE session_id=?", args: [id!] });
  expect(rows).toMatchObject([{ outcome: "failed" }]);
  expect((await derivedRows(id!)).conditions).toMatchObject([{ status: "ok" }]);
  await deleteSession(id!);
}, 60_000);

test("the app converts an old F1 session in the background after it starts", async () => {
  const [id] = await importF1Sessions(1);
  const before = await readableContent(id!);
  await age(id!);
  await client.execute({ sql: "DELETE FROM lap_conditions WHERE session_id=?", args: [id!] });
  const worker = startStartupWorker(() => {}, () => {}, () => {}, () => {});
  try {
    while (!await isCompactRecording(await storedSession(id!))) await Bun.sleep(20);
  } finally {
    await worker.stop();
  }
  expect(Bun.deepEquals(await readableContent(id!), before)).toBeTrue();
  expect((await derivedRows(id!)).conditions).toMatchObject([{ status: "ok" }]);
  await deleteSession(id!);
}, 60_000);

test("the background worker gives the recordings back when a session starts recording", async () => {
  const host = new RecordingLeaseHost((message) => worker.receive(message));
  const worker = new RecordingLeaseClient((message) => host.receive(message));
  const lease = await worker.acquire();
  expect(lease!.signal.aborted).toBeFalse();
  recordingActive = true;
  await once(lease!.signal, "abort");
  lease!.release();
  expect(await worker.acquire()).toBeNull();
  recordingActive = false;
  const next = await worker.acquire();
  worker.close();
  expect(next!.signal.aborted).toBeTrue();
  next!.release();
  expect(await worker.acquire()).toBeNull();
});
