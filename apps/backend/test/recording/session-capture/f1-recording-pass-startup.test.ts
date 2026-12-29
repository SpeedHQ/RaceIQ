import { afterEach, expect, test } from "bun:test";
import { once } from "node:events";
import { utimes } from "node:fs/promises";
import { client } from "@raceiq/db";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { isCompactRecording } from "@raceiq/backend-core/session-capture/recording-pass";
import { registerActiveSessionQuery } from "@raceiq/backend-core/session-capture/session-activity";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { registerRaceStrategyFeature } from "@raceiq/race-strategy-core/server";
import { initServerGameAdapters } from "../../../src/games/init";
import { RecordingLeaseClient, RecordingLeaseHost } from "../../../src/runtime/recording-lease-port";
import { startStartupWorker } from "../../../src/runtime/startup-worker";
import { derivedRows, importF1Sessions, readableContent, storedSession } from "../../support/session-capture/f1-recording";

initGameAdapters();
initServerGameAdapters();
registerRaceStrategyFeature();
registerDriverProfileLapNotifier(() => {});

let recordingActive = false;
registerActiveSessionQuery(() => recordingActive);
afterEach(() => { recordingActive = false; });

test("the app converts an old F1 session in the background after it starts", async () => {
  const [id] = await importF1Sessions(1);
  const before = await readableContent(id!);
  const { rawFile } = await storedSession(id!);
  const lastMonth = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  await utimes(rawFile!, lastMonth, lastMonth);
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
