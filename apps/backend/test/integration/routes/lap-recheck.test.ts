import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { iterateSessionFrames } from "@raceiq/capture-formats/session/framing";
import { SparseSessionRecorder } from "@raceiq/capture-formats/session/sparse-recorder";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { initServerGameAdapters } from "../../../src/games/init";
import { resourceRoutes } from "../../../src/routes/laps/resource-routes";

initGameAdapters();
initServerGameAdapters();

const FRAMES = 200;
const directory = join(resolveRecordingDirectory(), `recheck-${crypto.randomUUID()}`);
let sessionId: number | undefined;

afterAll(async () => {
  if (sessionId !== undefined) {
    await db.delete(laps).where(eq(laps.sessionId, sessionId)).run();
    await db.delete(sessions).where(eq(sessions.id, sessionId)).run();
  }
  rmSync(directory, { recursive: true, force: true });
});

const recheck = (id: number) => resourceRoutes.request(`/api/laps/${id}/recheck`, { method: "POST" });

test("rechecking a lap judges its recording again and stores the result", async () => {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, "drive.bin");
  const capture = gunzipSync(readFileSync("packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz"));
  const recorder = new SparseSessionRecorder("fm-2023");
  recorder.start(path);
  recorder.writeMetaFrame();
  const rawByteOffset = recorder.getCurrentByteOffset();
  let written = 0;
  for (const frame of iterateSessionFrames(capture)) {
    if (frame.readInt32LE(0) !== 1) continue;
    recorder.writeRecord(frame);
    if (++written === FRAMES) break;
  }
  await recorder.stop();
  ({ id: sessionId } = await db.insert(sessions).values({ gameId: "fm-2023", carId: "1", trackId: "", rawFile: path }).returning({ id: sessions.id }).get());

  // The recording holds a few seconds, so it cannot be a complete 90 s lap.
  const { id } = await db.insert(laps).values({ sessionId, lapNumber: 1, lapTime: 90, isValid: true, rawByteOffset, rawFrameCount: FRAMES }).returning({ id: laps.id }).get();
  const response = await recheck(id);
  expect(response.status).toBe(200);
  const result = await response.json() as { reason: string };
  expect(result).toMatchObject({ id, valid: false, reason: expect.any(String) });
  expect(await db.select({ isValid: laps.isValid, invalidReason: laps.invalidReason }).from(laps).where(eq(laps.id, id)).get()).toEqual({ isValid: false, invalidReason: result.reason });
});

test("a lap that does not exist cannot be rechecked", async () => {
  expect((await recheck(999_999_999)).status).toBe(404);
});
