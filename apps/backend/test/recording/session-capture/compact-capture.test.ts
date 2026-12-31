import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete, decodeLapFrameWindow } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { deleteSession, enqueueSessionCaptureSplit } from "@raceiq/backend-core/db/session-queries";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { importSessionFrames } from "@raceiq/backend-core/session-capture/import-pipeline";
import { iterateSessionCaptureRecordsFromSource, loadCaptureManifest, type SessionCaptureSource } from "@raceiq/backend-core/session-capture/source-loader";
import { runSessionCaptureSplitQueueOnce } from "@raceiq/backend-core/session-capture/split-manager";
import { writeCompactCaptureFile } from "@raceiq/capture-formats/session/compact-writer";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import { readStoredFile } from "@raceiq/capture-formats/session/stored-file";
import { db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { materializeRawFixture } from "@raceiq/test-support/data/materialize-recording-fixtures";
import { initServerGameAdapters } from "../../../src/games/init";
import { recordingFrames } from "../../support/session-capture/record-capture";

initGameAdapters();
initServerGameAdapters();
registerDriverProfileLapNotifier(() => {});

const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const APRIL_9 = `${SESSIONS}/f1-2025-2026-04-09T21-34-10-190Z.bin.gz`;
const APRIL_22 = `${SESSIONS}/f1-2025-2026-04-22T11-42-43-029Z/fixture.json`;
/** Enough for the first lap of each of the two sessions in the recording. */
const IMPORTED_PACKETS = 90_000;

let directory: string;
beforeAll(async () => { directory = await mkdtemp(join(tmpdir(), "raceiq-compact-")); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

function captureSource(rawFile: string): SessionCaptureSource {
  return { rawFile, source: null, gameId: "f1-2025", carId: "", trackId: "" };
}

/** Compares a stored capture with the bytes it was made from, both as records and as a file. */
async function expectSameCapture(compact: string, original: Buffer): Promise<void> {
  const expected = iterateSessionCaptureRecords(original);
  for await (const record of iterateSessionCaptureRecordsFromSource(captureSource(compact))) {
    const { value } = expected.next();
    if (!Bun.deepEquals(record, value)) throw new Error(`Record at ${value?.offset} differs`);
  }
  expect(expected.next().done).toBeTrue();
  let offset = 0;
  for await (const bytes of readStoredFile(compact)) {
    if (!original.subarray(offset, offset + bytes.length).equals(bytes)) throw new Error(`Bytes from ${offset} differ`);
    offset += bytes.length;
  }
  expect(offset).toBe(original.length);
}

test.each([APRIL_9, APRIL_22])("a whole F1 recording survives the compact format: %s", async (fixture) => {
  const path = fixture.endsWith("fixture.json") ? await materializeRawFixture(fixture) : fixture;
  const original = gunzipSync(await readFile(path));
  const compact = join(directory, "whole.bin");
  const { byteLength } = await writeCompactCaptureFile(compact, iterateSessionCaptureRecords(original), { sourceByteLength: original.length });
  expect(byteLength).toBeLessThan(original.length / 8);
  await expectSameCapture(compact, original);
  await rm(compact);
}, 120_000);

describe("laps of an imported F1 recording", () => {
  const sessionIds = new Set<number>();
  afterAll(async () => { for (const sessionId of sessionIds) await deleteSession(sessionId); });

  async function* openingPackets(): AsyncGenerator<Buffer> {
    let packets = 0;
    for await (const { frame } of recordingFrames("f1-2025", APRIL_9)) {
      yield frame;
      if (++packets === IMPORTED_PACKETS) return;
    }
  }

  /** Imports the start of the recording and cuts it into lap files the way the app does in the background. */
  async function importLapFiles() {
    const { laps: imported } = await importSessionFrames(openingPackets(), "f1-2025", { notifyDriverProfile: false });
    const files = [];
    for (const { lapId, sessionId } of imported) {
      if (!sessionIds.has(sessionId)) {
        sessionIds.add(sessionId);
        await enqueueSessionCaptureSplit(sessionId);
        while (await runSessionCaptureSplitQueueOnce(new Set([sessionId])));
      }
      const session = await db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
      const manifest = await loadCaptureManifest(session!.captureManifestFile!);
      const chunk = manifest.chunks.find(({ lapId: owner }) => owner === String(lapId))!;
      if (!("path" in chunk)) throw new Error("Expected a lap file");
      files.push({ lapId, chunk, path: join(dirname(session!.captureManifestFile!), chunk.path) });
    }
    return files;
  }

  test("open the same from compact files inside their bundle", async () => {
    const lapFiles = await importLapFiles();
    expect(lapFiles.length).toBeGreaterThan(0);
    for (const { lapId, chunk, path } of lapFiles) {
      const original = await readFile(path);
      const compact = join(directory, "lap.bin");
      await writeCompactCaptureFile(compact, iterateSessionCaptureRecordsFromSource(captureSource(path)), {
        sourceByteLength: original.length, totalFrames: original.readUInt32LE(8),
      });
      await expectSameCapture(compact, original);

      const window = [chunk.ownedFrameByteOffset!, chunk.ownedFrameCount!] as const;
      const expected = await decodeLapFrameWindow(captureSource(path), ...window);
      expect(expected.packets.length).toBeGreaterThan(1000);
      expect(Bun.deepEquals(await decodeLapFrameWindow(captureSource(compact), ...window), expected)).toBeTrue();

      cacheDelete(lapId);
      const before = await getLapById(lapId);
      expect(before?.telemetry.length).toBeGreaterThan(1000);
      await rename(compact, path);
      cacheDelete(lapId);
      const after = await getLapById(lapId);
      expect(after?.parseError).toBeUndefined();
      expect(Bun.deepEquals(after?.telemetry, before?.telemetry)).toBeTrue();
      await writeFile(path, original);
    }
  }, 120_000);
});
