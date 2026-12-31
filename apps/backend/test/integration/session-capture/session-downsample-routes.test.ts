import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { eq, inArray } from "drizzle-orm";
import { Hono } from "hono";
import { db, client as databaseClient } from "@raceiq/db";
import { cacheDelete, parseRawLapFrames } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { readStoredEncoding } from "@raceiq/capture-formats/session/stored-file";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { lapSlicingWorkerJob } from "@raceiq/backend-core/session-capture/lap-slice-builder";
import { DirectCaptureRecording } from "@raceiq/backend-core/session-capture/direct-recorder";
import { iterateSessionCaptureRecordsFromSource } from "@raceiq/backend-core/session-capture/source-loader";
import { splitCapturePromise } from "@raceiq/capture-splitting";
import type { DetectorOwnershipWindow } from "@raceiq/telemetry-core/processor/ordinal-engine";
import { laps, sessions } from "@raceiq/db/schema";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { resolveRecordingDirectory } from "@raceiq/runtime-config/recording-directory";
import { withSessionCaptureMaintenanceLock } from "@raceiq/backend-core/session-capture/maintenance-lock";
import { disposeRecordingMaintenanceRuntime } from "@raceiq/backend-core/session-capture/maintenance-runtime";
import { admitMaintenance, getRecordingMaintenanceController, releaseMaintenance } from "@raceiq/backend-core/session-capture/maintenance-runtime";
import { beginRecordingStorageImport, reserveRecordingStorageOperation } from "@raceiq/backend-core/session-capture/storage-activity";
import { buildSessionDownsamplePlan } from "@raceiq/backend-core/session-capture/session-downsample";
import type { SessionDownsampleStatus } from "@raceiq/shared/racing/sessions/downsample";
import { iterateSessionFrames } from "@raceiq/capture-formats/session/framing";
import { SparseSessionRecorder } from "@raceiq/capture-formats/session/sparse-recorder";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../../src/games/init";
import { resourceRoutes } from "../../../src/routes/laps/resource-routes";
import { storageRoutes } from "../../../src/routes/system/storage-routes";

initGameAdapters();
initServerGameAdapters();
const app = new Hono().route("/", storageRoutes).route("/", resourceRoutes);
const insertedSessions: number[] = [];
const insertedLaps: number[] = [];
const ownedDirs: string[] = [];
const fixturePath = resolve("packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz");
const BASE_TIMESTAMP = 1_800_000_000_000;

beforeAll(() => runWorkerJobsInline([lapSlicingWorkerJob]));
afterAll(() => runWorkerJobsInline(null));

function createOwnedDirectory(): string {
  const directory = resolve(join(resolveRecordingDirectory(), `downsample-route-${crypto.randomUUID()}`));
  mkdirSync(directory, { recursive: true });
  ownedDirs.push(directory);
  return directory;
}

async function createCapture(sampleIntervalMs = 10): Promise<{ path: string; rawByteOffset: number; sourceBytes: number }> {
  const sourceFrames = [...iterateSessionFrames(gunzipSync(readFileSync(fixturePath)))].slice(0, 520);
  const baseline = sourceFrames.find(frame => frame.readInt32LE(0) === 1);
  if (!baseline) throw new Error("FM route fixture has no active telemetry frame");
  const path = join(createOwnedDirectory(), "route-fixture.bin");
  const recorder = new SparseSessionRecorder("fm-2023");
  recorder.start(path);
  recorder.writeMetaFrame();
  const rawByteOffset = recorder.getCurrentByteOffset();
  for (let index = 0; index < 1_000; index++) {
    const frame = Buffer.from(baseline);
    frame.writeUInt32LE(Math.round(index * sampleIntervalMs), 4);
    recorder.writeRecord(frame, BASE_TIMESTAMP + Math.round(index * sampleIntervalMs));
  }
  await recorder.stop();
  return { path, rawByteOffset, sourceBytes: statSync(path).size };
}

async function insertFixture(file: string, rawByteOffset: number): Promise<number> {
  const { id } = await db
    .insert(sessions)
    .values({
      gameId: "fm-2023",
      carId: "route-test-car",
      trackId: "route-test-track",
      rawFile: file,
      createdAt: new Date(Date.now() - 100 * 86_400_000).toISOString(),
    })
    .returning({ id: sessions.id })
    .get();
  insertedSessions.push(id);
  const lap = await db
    .insert(laps)
    .values({
      sessionId: id,
      lapNumber: 1,
      lapTime: 10,
      isValid: true,
      rawByteOffset,
      rawFrameCount: 1_000,
    })
    .returning({ id: laps.id })
    .get();
  insertedLaps.push(lap.id);
  return id;
}

async function post(path: string, body: string): Promise<Response> {
  return app.request(path, { method: "POST", headers: { "Content-Type": "application/json" }, body });
}

async function getStatus(): Promise<SessionDownsampleStatus> {
  const response = await app.request("/api/storage/session-downsample");
  expect(response.status).toBe(200);
  return await response.json();
}

async function waitForTerminalStatus(): Promise<SessionDownsampleStatus> {
  const deadline = Date.now() + 20_000;
  let status = await getStatus();
  while (status.status === "running" && Date.now() < deadline) {
    await new Promise<void>((resolveTick) => setTimeout(resolveTick, 10));
    status = await getStatus();
  }
  if (status.status === "running") throw new Error("Downsample job did not reach terminal status before deadline");
  return status;
}

afterEach(async () => {
  await databaseClient.execute("DROP TRIGGER IF EXISTS downsample_bundle_failure");
  await disposeRecordingMaintenanceRuntime();
  if (insertedLaps.length)
    await db
      .delete(laps)
      .where(inArray(laps.id, insertedLaps.splice(0)))
      .run();
  if (insertedSessions.length)
    await db
      .delete(sessions)
      .where(inArray(sessions.id, insertedSessions.splice(0)))
      .run();
  for (const dir of ownedDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type StoredLap = NonNullable<Awaited<ReturnType<typeof getLapById>>>;

async function recordDirectCapture(sourcePath: string, manifestPath: string, sessionId: number, lapId: number): Promise<void> {
  const capture = new DirectCaptureRecording("fm-2023", dirname(manifestPath), manifestPath);
  await capture.ready;
  capture.attachSession(sessionId, Promise.resolve(), () => {});
  let count = 0;
  const window: DetectorOwnershipWindow = {
    revision: 1, lapNumber: 1, startOffset: 12, startOrdinal: 0,
    frameCount: 1, status: "provisional", trailingContextFrameCount: 0, bounded: true,
  };
  try {
    for await (const record of iterateSessionCaptureRecordsFromSource({
      rawFile: sourcePath, source: null, gameId: "fm-2023", carId: "route-test-car", trackId: "route-test-track",
    })) {
      if (record.kind !== "frame") continue;
      capture.writeRecord(record.frame, record.frameTimeMs);
      if (count++ === 0) {
        capture.processTransitions([{
          revision: 1, kind: "window-start", window,
          state: { revision: 1, watermarkOffset: null, nextWindowStartOffset: null, windows: [] },
        }], null);
        capture.bindLap({ sessionId, lapId, lapNumber: 1, startByteOffset: 12, frameCount: 1_000 });
      }
    }
    capture.processTransitions([{
      revision: 2, kind: "window-finalized", window: { ...window, revision: 2, frameCount: count, status: "final" },
      state: { revision: 2, watermarkOffset: null, nextWindowStartOffset: null, windows: [] },
    }], null);
  } finally {
    await capture.stop();
  }
}

async function splitCapture(
  fixture: Awaited<ReturnType<typeof createCapture>>,
  manifestPath: string,
  sessionId: number,
  lapId: number,
): Promise<void> {
  const manifest = await splitCapturePromise({
    sourcePath: fixture.path, outputDirectory: dirname(manifestPath), gameId: "fm-2023", sourceRevision: "route-split",
    lapWindows: [{ lapId: String(lapId), lapNumber: 1, startByteOffset: fixture.rawByteOffset, frameCount: 800, trailingContextFrameCount: 1 }],
  });
  const chunk = manifest.chunks.find((chunk) => chunk.lapId === String(lapId))!;
  await db.update(sessions).set({ captureLayoutVersion: 1, captureManifestFile: manifestPath }).where(eq(sessions.id, sessionId));
  await db.update(laps).set({
    rawFrameCount: 800, captureChunkId: chunk.id, sourceFrameStart: null, sourceFrameCount: chunk.ownedFrameCount,
  }).where(eq(laps.id, lapId));
}

async function expectCompressedCaptureReplays(lapId: number, manifestPath: string, before: StoredLap): Promise<void> {
  const exportLap = async () => {
    const response = await app.request(`/api/laps/${lapId}/export-bin`);
    expect(response.status).toBe(200);
    return gunzipSync(Buffer.from(await response.arrayBuffer()));
  };
  const exported = await exportLap();
  await runUserCompressionNow();
  const chunkPath = join(dirname(manifestPath), readdirSync(dirname(manifestPath)).find((name) => name.endsWith(".bin"))!);
  expect(await readStoredEncoding(chunkPath)).toBe("zstd");
  cacheDelete(lapId);
  const compressed = await getLapById(lapId);
  expect(compressed?.parseError).toBeUndefined();
  expect(compressed?.telemetry).toEqual(before.telemetry);
  expect(await exportLap()).toEqual(exported);
}

async function expectLapStillReplays(lapId: number): Promise<void> {
  cacheDelete(lapId);
  const kept = await getLapById(lapId);
  expect(kept?.parseError).toBeUndefined();
  expect(kept!.telemetry.length).toBeGreaterThan(0);
}

async function expectReducedReplay(sessionId: number, lapId: number, manifestPath: string, before: StoredLap): Promise<void> {
  const stored = await db.select().from(sessions).where(eq(sessions.id, sessionId)).get();
  expect(stored?.captureManifestFile).not.toBe(manifestPath);
  expect(stored?.captureLayoutVersion).toBe(1);
  expect(stored?.downsampledFrequencyHz).toBe(50);
  const after = await getLapById(lapId);
  expect(after?.parseError).toBeUndefined();
  expect(after!.telemetry.length).toBeLessThan(before.telemetry.length * 0.6);
  expect(after!.telemetry[0]).toEqual(before.telemetry[0]);
  expect(after!.telemetry.at(-1)).toEqual(before.telemetry.at(-1));
  expect((await db.select({ notes: laps.notes }).from(laps).where(eq(laps.id, lapId)).get())?.notes).toBe("keep lap notes");
  expect(after?.lapTime).toBe(before.lapTime);
}

async function createRecordedLap(direct: boolean) {
  const fixture = await createCapture();
  const manifestPath = join(createOwnedDirectory(), direct ? "capture-manifest.json" : "manifest.json");
  const id = await insertFixture(direct ? manifestPath : fixture.path, direct ? 12 : fixture.rawByteOffset);
  const lapId = insertedLaps.at(-1)!;
  if (direct) {
    await recordDirectCapture(fixture.path, manifestPath, id, lapId);
  } else {
    await splitCapture(fixture, manifestPath, id, lapId);
  }
  return { fixture, manifestPath, id, lapId };
}

for (const layout of ["direct", "direct-compressed", "split", "split-failure"] as const) {
  const direct = layout === "direct" || layout === "direct-compressed";
  test(layout === "direct-compressed"
    ? "a compressed live capture replays, exports, and survives downsampling"
    : `${layout} capture preview and downsample publish reduced authoritative lap replay`, async () => {
    const { fixture, manifestPath, id, lapId } = await createRecordedLap(direct);
    await db.update(laps).set({ notes: "keep lap notes" }).where(eq(laps.id, lapId));
    const before = await getLapById(lapId);
    expect(before?.parseError).toBeUndefined();
    expect(before!.telemetry.length).toBeGreaterThanOrEqual(800);
    if (layout === "direct-compressed") {
      await expectCompressedCaptureReplays(lapId, manifestPath, before!);
    }
    const request = { mode: "older-than", olderThanDays: 30, targetHz: 50 };
    const preview = await post("/api/storage/session-downsample/preview", JSON.stringify(request));
    const beforeSession = await db.select().from(sessions).where(eq(sessions.id, id)).get();
    const beforeLap = await db.select().from(laps).where(eq(laps.id, lapId)).get();
    const originalManifest = readFileSync(manifestPath);
    if (layout === "split-failure") {
      await databaseClient.execute(`CREATE TRIGGER downsample_bundle_failure BEFORE UPDATE OF raw_file ON sessions WHEN old.id=${id} BEGIN SELECT RAISE(ABORT,'injected bundle publication failure'); END`);
    }
    expect(preview.status).toBe(200);
    expect((await preview.json() as { candidateSessionIds: number[] }).candidateSessionIds).toContain(id);
    const accepted = await post("/api/storage/session-downsample", JSON.stringify(request));
    expect(accepted.status).toBe(202);
    const status = await waitForTerminalStatus();
    if (layout === "split-failure") {
      expect(status.status).toBe("error");
      expect(await db.select().from(sessions).where(eq(sessions.id, id)).get()).toEqual(beforeSession);
      expect(await db.select().from(laps).where(eq(laps.id, lapId)).get()).toEqual(beforeLap);
      expect(readFileSync(manifestPath)).toEqual(originalManifest);
      expect((await getLapById(lapId))?.telemetry).toEqual(before?.telemetry);
      expect(readdirSync(dirname(fixture.path))).toEqual(["route-fixture.bin"]);
      return;
    }
    expect(status.status).toBe("success");
    if (layout === "direct-compressed") {
      await expectLapStillReplays(lapId);
      return;
    }
    expect(status.convertedFiles).toBe(1);
    await expectReducedReplay(id, lapId, manifestPath, before!);
    expect(status.freedBytes).toBeGreaterThan(0);
  });
}

describe("session downsample storage routes", () => {
  test("strictly validates JSON, mode, age, frequency, and unknown fields", async () => {
    for (const body of [
      "{",
      JSON.stringify({ mode: "all", targetHz: 55 }),
      JSON.stringify({ mode: "all", targetHz: 50, extra: true }),
      JSON.stringify({ mode: "older-than", targetHz: 50, olderThanDays: 7 }),
      JSON.stringify({ mode: "older-than", targetHz: 50 }),
      JSON.stringify({ mode: "unknown", targetHz: 50 }),
      JSON.stringify({ mode: "all" }),
    ]) {
      const response = await post("/api/storage/session-downsample/preview", body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "Invalid downsample request" });
    }
  });

  test("preview applies 3 Hz source-rate tolerance", async () => {
    for (const sourceHz of [81, 83] as const) {
      const fixture = await createCapture(1000 / sourceHz);
      const id = await insertFixture(fixture.path, fixture.rawByteOffset);
      const plan = await buildSessionDownsamplePlan({ mode: "all", targetHz: 80 });
      expect(plan.groups.some((group) => group.rows.some((row) => row.id === id))).toBe(false);

      const response = await post("/api/storage/session-downsample/preview", JSON.stringify({ mode: "all", targetHz: 80 }));

      expect(response.status).toBe(200);
      const preview = (await response.json()) as { candidateSessionIds: number[]; skipped: { sessionIds: number[]; reason: string }[] };
      expect(preview.candidateSessionIds).not.toContain(id);
      expect(preview.skipped).toContainEqual({ sessionIds: [id], reason: "already-at-or-below-target" });
    }
  });
  test("preview reads real timestamped recording without changing source, indexes, or settings", async () => {
    const fixture = await createCapture();
    const id = await insertFixture(fixture.path, fixture.rawByteOffset);
    const beforeFile = readFileSync(fixture.path);
    const settingsBefore = loadSettings();
    const before = await db
      .select({ rawFile: sessions.rawFile, cap: sessions.downsampledFrequencyHz, offset: laps.rawByteOffset, count: laps.rawFrameCount })
      .from(sessions)
      .innerJoin(laps, eq(laps.sessionId, sessions.id))
      .where(inArray(sessions.id, [id]))
      .get();

    const response = await post("/api/storage/session-downsample/preview", JSON.stringify({ mode: "all", targetHz: 50 }));

    expect(response.status).toBe(200);
    const preview = (await response.json()) as { candidateSessionIds: number[]; fileCount: number; sourceBytes: number };
    expect(preview.candidateSessionIds).toContain(id);
    expect(preview.fileCount).toBeGreaterThan(0);
    expect(preview.sourceBytes).toBeGreaterThanOrEqual(fixture.sourceBytes);
    expect(readFileSync(fixture.path)).toEqual(beforeFile);
    expect(
      await db
        .select({ rawFile: sessions.rawFile, cap: sessions.downsampledFrequencyHz, offset: laps.rawByteOffset, count: laps.rawFrameCount })
        .from(sessions)
        .innerJoin(laps, eq(laps.sessionId, sessions.id))
        .where(inArray(sessions.id, [id]))
        .get(),
    ).toEqual(before);
    const settingsAfter = loadSettings();
    expect(settingsAfter.sessionDownsampleEnabled).toBe(settingsBefore.sessionDownsampleEnabled);
    expect(settingsAfter.sessionDownsampleAgeDays).toBe(settingsBefore.sessionDownsampleAgeDays);
    expect(settingsAfter.sessionDownsampleFrequencyHz).toBe(settingsBefore.sessionDownsampleFrequencyHz);
    expect(settingsAfter.recordingFrequencyHz).toBe(settingsBefore.recordingFrequencyHz);
  });

  for (const request of [{ mode: "all", targetHz: 50 } as const, { mode: "older-than", olderThanDays: 30, targetHz: 50 } as const]) {
    test(`accepts ${request.mode} request and completes real replayable rewrite`, async () => {
      const fixture = await createCapture();
      const id = await insertFixture(fixture.path, fixture.rawByteOffset);
      const settingsBefore = loadSettings();
      const accepted = await post("/api/storage/session-downsample", JSON.stringify(request));
      expect(accepted.status).toBe(202);
      expect(await accepted.json()).toEqual({ accepted: true });

      const status = await waitForTerminalStatus();
      expect(status.status).toBe("success");
      expect(status.request).toEqual(request);
      expect(status.done).toBe(status.total);
      expect(status.convertedFiles).toBe(1);
      const stored = await db.select().from(sessions).where(eq(sessions.id, id)).get();
      const lap = await db
        .select()
        .from(laps)
        .where(eq(laps.id, insertedLaps.at(-1)!))
        .get();
      expect(stored?.downsampledFrequencyHz).toBe(50);
      expect(stored?.rawFile).not.toBe(fixture.path);
      expect(stored?.rawFile).not.toBeNull();
      expect(statSync(stored!.rawFile!).size).toBeLessThan(fixture.sourceBytes);
      expect(lap?.rawFrameCount).toBe(501);
      const replayed = await parseRawLapFrames(
        { rawFile: stored!.rawFile!, source: null, gameId: "fm-2023", carId: stored!.carId!, trackId: stored!.trackId! },
        lap!.rawByteOffset!,
        lap!.rawFrameCount!,
      );
      expect(replayed.length).toBeGreaterThan(0);
      const settingsAfter = loadSettings();
      expect(settingsAfter.sessionDownsampleEnabled).toBe(settingsBefore.sessionDownsampleEnabled);
      expect(settingsAfter.sessionDownsampleAgeDays).toBe(settingsBefore.sessionDownsampleAgeDays);
      expect(settingsAfter.sessionDownsampleFrequencyHz).toBe(settingsBefore.sessionDownsampleFrequencyHz);
      expect(settingsAfter.recordingFrequencyHz).toBe(settingsBefore.recordingFrequencyHz);
    });
  }


  test("compression admission conflict returns actionable 409", async () => {
    const release = reserveRecordingStorageOperation("directory-move");
    try {
      const response = await post("/api/storage/compress", "{}");
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "MOVE_ACTIVE",
        error: "Recording storage operation is active",
      });
    } finally {
      release();
    }
  });

  test("compression maintenance admission conflict returns actionable 409", async () => {
    const runtime = getRecordingMaintenanceController();
    expect(await runtime.managed.runPromise(admitMaintenance(runtime, "maintenance"))).toBe(true);
    try {
      const response = await post("/api/storage/compress", "{}");
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "MOVE_ACTIVE",
        error: "Recording storage operation is active",
      });
    } finally {
      await runtime.managed.runPromise(releaseMaintenance(runtime));
    }
  });
  test("duplicate admission returns 409 without resetting an active job", async () => {
    const fixture = await createCapture();
    await insertFixture(fixture.path, fixture.rawByteOffset);
    let releaseLock!: () => void;
    let enteredLock!: () => void;
    const lockEntered = new Promise<void>((resolveEntered) => {
      enteredLock = resolveEntered;
    });
    const releaseGate = new Promise<void>((resolveRelease) => {
      releaseLock = resolveRelease;
    });
    const heldLock = withSessionCaptureMaintenanceLock(async () => {
      enteredLock();
      await releaseGate;
    });
    await lockEntered;
    try {
      const first = await post("/api/storage/session-downsample", JSON.stringify({ mode: "all", targetHz: 50 }));
      expect(first.status).toBe(202);
      const original = await getStatus();
      expect(original.status).toBe("running");
      expect(original.request).toEqual({ mode: "all", targetHz: 50 });
      expect(original.done).toBe(0);
      const duplicate = await post("/api/storage/session-downsample", JSON.stringify({ mode: "all", targetHz: 60 }));
      expect(duplicate.status).toBe(409);
      const afterDuplicate = await getStatus();
      expect(afterDuplicate.status).toBe("running");
      expect(afterDuplicate.request).toEqual({ mode: "all", targetHz: 50 });
      expect(afterDuplicate.done).toBe(0);
    } finally {
      releaseLock();
      await heldLock;
      await waitForTerminalStatus();
    }
  });

  for (const operation of ["import", "directory-move", "layout-migration"] as const) {
    test(`${operation} ownership rejects archival admission without resetting status`, async () => {
      const before = await getStatus();
      const release = operation === "import" ? beginRecordingStorageImport() : reserveRecordingStorageOperation(operation);
      try {
        const response = await post("/api/storage/session-downsample", JSON.stringify({ mode: "all", targetHz: 50 }));
        expect(response.status).toBe(409);
        expect((await response.json()).code).toBe(operation === "import" ? "IMPORT_ACTIVE" : "MOVE_ACTIVE");
        expect(await getStatus()).toEqual(before);
      } finally {
        release();
      }
    });
  }
});
