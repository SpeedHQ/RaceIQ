import { afterAll, beforeAll, expect, test } from "bun:test";
import { gunzipSync } from "node:zlib";
import { assertF1ModeCounts } from "@raceiq/backend-core/session-capture/f1-upload-mode";
import { prepareOnlineLapRecording } from "@raceiq/backend-core/session-capture/online-recording-producer";
import { claimLocalAccountOwner } from "@raceiq/db/local-account-queries";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { MAX_ONLINE_UPLOAD_BYTES } from "@raceiq/online/server/payload";
import { initServerGameAdapters } from "../../../src/games/init";
import { recordCapture, type RecordedCapture, recordingFrames } from "../../support/session-capture/record-capture";

initGameAdapters();
initServerGameAdapters();

const SESSION_TIME_OFFSET = 15;
const FIXTURE = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-09T21-34-10-190Z.bin.gz";
/** The recording holds no arrival times, so the steps of the game's own session clock stand in for them. */
async function* timedFrames() {
  let frameTimeMs = Date.UTC(2026, 0, 1);
  let previous = 0;
  for await (const { frame } of recordingFrames("f1-2025", FIXTURE)) {
    const sessionMs = Math.round(frame.readFloatLE(SESSION_TIME_OFFSET) * 1000);
    const step = sessionMs - previous;
    if (step > 0 && step < 1000) frameTimeMs += step;
    previous = sessionMs;
    yield { frame, frameTimeMs };
  }
}

let capture: RecordedCapture;

beforeAll(async () => {
  await claimLocalAccountOwner("a2345678-1234-5678-9abc-def012345678");
  capture = await recordCapture("f1-2025", timedFrames(), { lapLimit: 3, sourceOrigin: { kind: "native_capture" } });
}, 120_000);
afterAll(() => capture.dispose());

test("a lap RaceIQ recorded can be sent", async () => {
  const { lapId } = capture.laps[2]!;
  const prepared = await prepareOnlineLapRecording(lapId);
  expect(prepared).toMatchObject({ gameId: "f1-2025", carId: "41", trackId: "32", lapId });
  expect(prepared.recording.byteLength).toBeLessThan(MAX_ONLINE_UPLOAD_BYTES);
  expect(prepared.setup).not.toBeNull();
}, 60_000);

test("the first lap of a session can be sent, although its first packets hold no settings and no setup yet", async () => {
  // The recording starts with another session, halfway around the track.
  const prepared = await prepareOnlineLapRecording(capture.laps[1]!.lapId);
  expect(() => assertF1ModeCounts(gunzipSync(prepared.recording))).not.toThrow();
  expect(prepared.setup).toBeNull();
}, 60_000);
