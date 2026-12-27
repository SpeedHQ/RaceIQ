import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessionCaptureSplitJobs, sessions } from "@raceiq/db/schema";
import { deleteSession, enqueueSessionCaptureSplit, insertSession } from "@raceiq/backend-core/db/session-queries";
import { withSessionCaptureMaintenanceLock } from "@raceiq/backend-core/session-capture/maintenance-lock";
import { registerActiveSessionQuery } from "@raceiq/backend-core/session-capture/session-activity";
import { encodeFrameLength, encodeMetaFrame, encodeSparseCaptureFormatFrame } from "@raceiq/capture-formats/session/framing";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { initServerGameAdapters } from "../../../src/games/init";
import { runSessionCaptureSplitQueueOnce } from "@raceiq/backend-core/session-capture/split-manager";

initServerGameAdapters();

const FRAME_COUNT = 200_000;
const originalDirectory = loadSettings().recordingDirectory;
let root: string;
let capture: string;
let bytes: Buffer;
let sessionId: number;
let recordingActive = false;

async function splitJob() {
  const job = await db.select().from(sessionCaptureSplitJobs).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).get();
  if (!job) throw new Error("Split job is missing");
  return job;
}

beforeEach(async () => {
  recordingActive = false;
  registerActiveSessionQuery(() => recordingActive);
  root = await mkdtemp(join(tmpdir(), "raceiq-split-priority-"));
  capture = join(root, "fm-2023", "own", "capture.bin");
  await mkdir(join(root, "fm-2023", "own"), { recursive: true });
  saveSettings({ ...loadSettings(), recordingDirectory: root });
  const prefix = Buffer.concat([encodeMetaFrame(1), encodeSparseCaptureFormatFrame()]);
  const frame = Buffer.concat([encodeFrameLength(4), Buffer.from([1, 2, 3, 4])]);
  bytes = Buffer.concat([prefix, Buffer.alloc(frame.length * FRAME_COUNT, frame)]);
  await writeFile(capture, bytes);
  sessionId = await insertSession("split-priority-car", "track", "fm-2023");
  await db.update(sessions).set({ rawFile: capture, ownership: "mine" }).where(eq(sessions.id, sessionId)).run();
  await db.insert(laps).values({ sessionId, lapNumber: 1, lapTime: 60, rawByteOffset: prefix.length, rawFrameCount: FRAME_COUNT }).run();
  expect(await enqueueSessionCaptureSplit(sessionId)).toBe(true);
});

afterEach(async () => {
  registerActiveSessionQuery(() => false);
  await deleteSession(sessionId);
  saveSettings({ ...loadSettings(), recordingDirectory: originalDirectory ?? null });
  await rm(root, { recursive: true, force: true });
});

test("leaves split jobs queued while a session is active", async () => {
  const queued = await splitJob();
  recordingActive = true;
  expect(await runSessionCaptureSplitQueueOnce(new Set([sessionId]))).toBe(false);
  expect(await splitJob()).toEqual(queued);
});

test("a recording start interrupts a running split, which later completes on the same attempt", async () => {
  await db.update(sessionCaptureSplitJobs).set({ attemptId: 2 }).where(eq(sessionCaptureSplitJobs.sessionId, sessionId)).run();
  const queued = await splitJob();
  const sourceBefore = await stat(capture);

  const interrupted = runSessionCaptureSplitQueueOnce(new Set([sessionId]));
  let staging: string | null = null;
  const deadline = Date.now() + 10_000;
  while (!staging || !existsSync(staging)) {
    if (Date.now() > deadline) throw new Error("Split did not start staging");
    await Bun.sleep(1);
    staging = (await splitJob()).stagingPath;
  }
  recordingActive = true;
  const statusWithLock = await withSessionCaptureMaintenanceLock(async () => (await splitJob()).status);
  expect(statusWithLock).not.toBe("ready");
  await interrupted;

  const requeued = await splitJob();
  expect(requeued).toMatchObject({
    status: "queued", jobId: queued.jobId, attemptId: 2, pendingSourceRevision: queued.pendingSourceRevision,
    completedLapArtifacts: 0, errorCode: null,
  });
  expect(requeued.sequence).toBeGreaterThan(queued.sequence);
  expect(existsSync(staging)).toBe(false);
  expect(existsSync(staging.slice(0, -".staging".length))).toBe(false);
  const sourceAfter = await stat(capture);
  expect([sourceAfter.ino, sourceAfter.size, sourceAfter.mtimeMs]).toEqual([sourceBefore.ino, sourceBefore.size, sourceBefore.mtimeMs]);
  expect((await readFile(capture)).equals(bytes)).toBe(true);

  recordingActive = false;
  expect(await runSessionCaptureSplitQueueOnce(new Set([sessionId]))).toBe(true);
  expect(await splitJob()).toMatchObject({ status: "ready", attemptId: 2, completedLapArtifacts: 1 });
  expect((await readFile(capture)).equals(bytes)).toBe(true);
}, 60_000);
