import { afterAll, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { dirname } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { asc, eq, inArray } from "drizzle-orm";
import { parsePacket, resetParserState, subscribeParserSource } from "@raceiq/backend-core/games/packet-dispatch";
import { getLaps, getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { DirectSessionRecorderAdapter } from "@raceiq/backend-core/session-capture/direct-recorder";
import { LiveTelemetryPipeline } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { createSessionAnalyseRoutes } from "@raceiq/session-analyse/server";
import { getRecordingFixture } from "@raceiq/test-support/recordings/fixtures";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import { installWorkerPool, runWorkerJob } from "@raceiq/worker-pool/client";
import { WorkerJobError } from "@raceiq/worker-pool/job";
import { cornerCoaching } from "../../../src/ai/corner-coaching-job";
import { driverLapsJob } from "../../../src/driver-profile/lap-job";
import { lapEvidenceJob } from "../../../src/experiments/lap-evidence/job";
import { initServerGameAdapters } from "../../../src/games/init";
import { lapRoutes } from "../../../src/routes/laps/index";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { runReviewLineSpread } from "../../../src/worker-pool/jobs/line-spread-runner";

initGameAdapters();
initServerGameAdapters();

const POOL_SIZE = 4;
const RECORDING_LIMIT = 2;
/** Covers qualifying and the first laps of the race that follows it. */
const RECORDED_FRAMES = 130_000;
const FRAMES_BETWEEN_REQUESTS = 20_000;
const GAME_ID = "f1-2025";
const routes = createSessionAnalyseRoutes(runReviewLineSpread);
const createdSessions: { id: number; rawFile: string | null }[] = [];

afterAll(async () => {
  installWorkerPool(null);
  if (createdSessions.length) await db.delete(sessions).where(inArray(sessions.id, createdSessions.map(({ id }) => id))).run();
  for (const { rawFile } of createdSessions) {
    if (rawFile) await rm(rawFile.endsWith("manifest.json") ? dirname(rawFile) : rawFile, { recursive: true, force: true });
  }
});

/** Records the frames through the live pipeline, calling `onProgress` while the session is still being written. */
async function recordLive(frames: readonly Buffer[], onProgress: (pipeline: LiveTelemetryPipeline) => void) {
  resetParserState(GAME_ID);
  const before = new Set((await db.select({ id: sessions.id }).from(sessions).all()).map(({ id }) => id));
  const recorder = new DirectSessionRecorderAdapter("others");
  const failures: unknown[] = [];
  const ws = new class extends NullWsAdapter {
    override broadcastNotification(event: Record<string, unknown>) { if (event.type === "recording-failed") failures.push(event.error); }
  }();
  const pipeline = new LiveTelemetryPipeline(new RealDbAdapter({ notifyDriverProfile: false }), ws, { recorder, bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true });
  const unsubscribe = subscribeParserSource((input) => pipeline.captureParserSource(input));
  try {
    for (const [index, frame] of frames.entries()) {
      const bytes = Buffer.from(frame);
      const packet = parsePacket(bytes);
      if (packet) await pipeline.processPacket(packet, bytes);
      if (index % 128 === 127) {
        await recorder.drainWrites();
        await nextTurn();
      }
      if (index % FRAMES_BETWEEN_REQUESTS === FRAMES_BETWEEN_REQUESTS - 1) onProgress(pipeline);
    }
  } finally {
    await pipeline.finalizeCurrentSession();
    unsubscribe();
  }
  const created = (await db.select().from(sessions).all()).filter(({ id }) => !before.has(id));
  createdSessions.push(...created);
  expect(failures).toEqual([]);
  const saved = await db.select().from(laps).where(inArray(laps.sessionId, created.map(({ id }) => id))).orderBy(asc(laps.id)).all();
  const decoded = new Map((await getLapsByIds(saved.map(({ id }) => id))).map((lap) => [lap.id, lap.telemetry.length]));
  return {
    sessionIds: created.map(({ id }) => id),
    laps: saved.map((lap) => ({ lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, packets: decoded.get(lap.id) })),
  };
}

test("requests during a live recording finish without losing packets, and the driver profile waits", async () => {
  const fixture = getRecordingFixture("f1-2025-2026-04-09T21-34-10-190Z.bin.gz");
  if (!fixture) throw new Error("F1 recording fixture missing");
  const frames = readUdpDump(fixture).slice(0, RECORDED_FRAMES);
  const undisturbed = await recordLive(frames, () => {});
  expect(undisturbed.laps.length).toBeGreaterThan(2);

  const newestEarlierSession = Math.max(...undisturbed.sessionIds);
  let recording = false;
  let mostWorkers = 0;
  let liveLapRequests = 0;
  const outcomes: Promise<void>[] = [];
  const pool = createBackendWorkerPool({ size: POOL_SIZE, isRecording: () => recording });
  installWorkerPool(pool);
  const profileRejections: unknown[] = [];

  async function requestEverything(): Promise<void> {
    // A saved lap has no telemetry until its file is on disk, and the app offers no actions for it before that.
    const rows = (await getLaps(GAME_ID, 1_000)).filter(({ telemetryAvailable }) => telemetryAvailable).toSorted((a, b) => a.id - b.id);
    const live = rows.filter((lap) => lap.sessionId > newestEarlierSession);
    if (live.length > 0) liveLapRequests++;
    const target = (live.length > 0 ? live : rows).at(-1)!;
    const sameSession = rows.filter((lap) => lap.sessionId === target.sessionId);
    const ids = sameSession.map(({ id }) => id);
    const profile = runWorkerJob(driverLapsJob, { laps: [{ lapId: target.id, work: "style" }] }).then(
      () => { throw new Error("The driver profile ran during a recording"); },
      (error: unknown) => { profileRejections.push(error); },
    );
    const alignable = ids.length > 1 ? ids : rows.filter((lap) => lap.sessionId === newestEarlierSession).map(({ id }) => id);
    const [spread, aligned] = await Promise.all([
      routes.request(`/api/laps/review-line-spread?gameId=${GAME_ID}&sessionId=${target.sessionId}&lapIds=${ids.join(",")}`),
      lapRoutes.request("/api/laps/aligned-telemetry", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Game-Id": GAME_ID }, body: JSON.stringify({ ids: alignable.slice(0, 2), step: 1 }),
      }),
      runWorkerJob(lapEvidenceJob, { laps: sameSession, fallback: null, strictBranch: false, sourceScope: "branch", headOwnLapCount: null, lapBreakdown: [] }),
      runWorkerJob(cornerCoaching, { targetId: target.id, roster: sameSession }),
      profile,
    ]);
    expect([spread.status, aligned.status], aligned.ok ? undefined : await aligned.text()).toEqual([200, 200]);
  }

  let requested = 0;
  const disturbed = await recordLive(frames, (pipeline) => {
    recording = pipeline.isSessionActive;
    mostWorkers = Math.max(mostWorkers, pool.workerCount());
    if (!recording) return;
    requested++;
    outcomes.push(requestEverything());
  });
  await Promise.all(outcomes);
  recording = false;
  await pool.close();

  expect(requested).toBeGreaterThan(1);
  expect(liveLapRequests).toBeGreaterThan(0);
  expect(mostWorkers).toBeGreaterThan(0);
  expect(mostWorkers).toBeLessThanOrEqual(RECORDING_LIMIT);
  expect(profileRejections).toHaveLength(requested);
  for (const error of profileRejections) {
    expect(error).toBeInstanceOf(WorkerJobError);
    expect((error as WorkerJobError).reason).toBe("recording");
  }
  expect(disturbed.laps).toEqual(undisturbed.laps);
}, 300_000);
