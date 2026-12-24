import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { and, desc, gt } from "drizzle-orm";
import { client, db } from "@raceiq/db";
import { deleteRacingLineCache, getRacingLineCache } from "@raceiq/db/racing-line-cache-queries";
import { laps, sessions } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { getSessionTelemetry } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import type { RacingLineBuildJob } from "@raceiq/backend-core/racing-line/worker";
import { removeRacingLineSvg } from "@raceiq/backend-core/racing-line/svg";
import { runSessionCaptureMaintenanceNow } from "@raceiq/backend-core/session-capture/compressor";
import { flushSessionRecorder, isRecordingSession, isSessionActive, setLiveIssuesEnabled } from "@raceiq/backend-core/telemetry/live-pipeline";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { racingLineToken } from "@raceiq/lap-replay/server/lap-job-tokens";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { getActiveStrategySessionId } from "@raceiq/race-strategy-core/server";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { LiveWorkerHost } from "../../src/live-worker/host";
import app from "../../src/routes/index";
import { blockThisThread, latestSessionId, startLiveWorkerHarness } from "./fixtures/live-worker-harness";
import { replayFrames, type ReplayPlan } from "./fixtures/live-worker-replay";

const LAP_ONE_END = 7_035;
const LAP_TWO_END = 13_469;
const TWO_LAPS: ReplayPlan = { stride: 20, to: LAP_TWO_END + 1_000 };

let harness: Awaited<ReturnType<typeof startLiveWorkerHarness>>;
beforeAll(async () => { harness = await startLiveWorkerHarness("ac-evo"); });
afterEach(() => harness.stopHosts());
afterAll(() => harness.close());

function replaySource(plan: ReplayPlan): LiveWorkerHost {
  const host = harness.createHost("./live-worker-replay-entry.ts", plan);
  host.setGames(["ac-evo"]);
  return host;
}

/** Records on this thread through the reader used when the worker is switched off. */
async function recordOnMain(plan: ReplayPlan) {
  const since = await latestSessionId();
  const memoryReader = new ReplayedKunosMemoryReader(replayFrames(plan));
  const reader = new AcEvoSharedMemoryReader({ ports: backendGameHostPorts, memoryReader });
  reader.start();
  await memoryReader.exhausted;
  await reader.stop();
  await flushSessionRecorder();
  return harness.recordedSince(since);
}

async function recordOnWorker(plan: ReplayPlan) {
  const since = await latestSessionId();
  const source = replaySource(plan);
  const ended = harness.replayEnds();
  source.launch();
  await ended;
  await source.shutDown();
  return harness.recordedSince(since);
}


test("the worker saves the same laps and recording as the main-thread path", async () => {
  const expected = await recordOnMain(TWO_LAPS);
  const actual = await recordOnWorker(TWO_LAPS);
  expect(expected).toHaveLength(1);
  expect(expected[0]!.laps.filter(({ lapTime }) => lapTime > 0).length).toBeGreaterThanOrEqual(2);
  expect(actual.map(({ identity, laps, packets }) => ({ identity, laps, packets }))).toEqual(expected.map(({ identity, laps, packets }) => ({ identity, laps, packets })));
}, 120_000);

test("frames keep arriving while the main thread is blocked", async () => {
  const dashboard = await harness.connectClient();
  const source = replaySource({ stride: 1, from: 200, to: 3_000 });
  source.launch();
  try {
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
    await Bun.sleep(1_000);
    await dashboard.takeFrames();
    const blockedAt = Date.now();
    blockThisThread(500);
    blockThisThread(500);
    const unblockedAt = Date.now();
    const arrivals = (await dashboard.takeFrames()).map(({ at }) => at).filter((at) => at <= unblockedAt + 100);
    const gaps = [blockedAt, ...arrivals.filter((at) => at > blockedAt), unblockedAt];
    expect(Math.max(...gaps.slice(1).map((at, index) => at - gaps[index]!))).toBeLessThanOrEqual(100);
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
}, 60_000);

test("a lap save that waits for the database loses, repeats and reorders nothing", async () => {
  const expected = await recordOnMain(TWO_LAPS);
  const since = await latestSessionId();
  const dashboard = await harness.connectClient();
  const source = replaySource(TWO_LAPS);
  const ended = harness.replayEnds();
  source.launch();
  await harness.until(async () => (await latestSessionId()) > since);
  await withDatabaseWrite(async () => {
    await dashboard.takeFrames();
    await Bun.sleep(5_000);
    const arrivals = (await dashboard.takeFrames()).map(({ at }) => at);
    expect(Math.max(...arrivals.slice(1).map((at, index) => at - arrivals[index]!))).toBeLessThanOrEqual(500);
  });
  await ended;
  await source.shutDown();
  await dashboard.close();
  const actual = await harness.recordedSince(since);
  expect(actual.map(({ identity, laps, packets }) => ({ identity, laps, packets }))).toEqual(expected.map(({ identity, laps, packets }) => ({ identity, laps, packets })));
}, 120_000);

test("a lap the database rejects is reported and later laps are still saved", async () => {
  harness.errors.length = 0;
  const dashboard = await harness.connectClient();
  await client.execute("CREATE TRIGGER reject_first_lap BEFORE INSERT ON laps WHEN NEW.lap_number = 1 BEGIN SELECT RAISE(ABORT, 'rejected by test'); END");
  try {
    const [recorded] = await recordOnWorker(TWO_LAPS);
    expect(recorded!.laps.map(({ lapNumber }) => lapNumber)).not.toContain(1);
    expect(recorded!.laps.map(({ lapNumber }) => lapNumber)).toContain(2);
    expect(harness.errors.join("\n")).toContain("rejected by test");
  } finally {
    await client.execute("DROP TRIGGER reject_first_lap");
    await dashboard.close();
  }
}, 60_000);

test("leaving the circuit and quitting mid-lap both close a readable recording", async () => {
  const leaving: ReplayPlan = { stride: 20, from: 200, to: LAP_ONE_END, freeRoam: [5_000, LAP_ONE_END] };
  const expected = await recordOnMain(leaving);
  const recorded = await recordOnWorker(leaving);
  expect(recorded.map(({ identity, laps, packets }) => ({ identity, laps, packets }))).toEqual(expected.map(({ identity, laps, packets }) => ({ identity, laps, packets })));
  expect(existsSync(recorded[0]!.session.captureManifestFile!)).toBe(true);
  expect(recorded[0]!.packets.length).toBeGreaterThan(200);

  const [quit] = await recordOnWorker({ stride: 20, from: 200, to: 4_000 });
  expect(quit!.packets.length).toBeGreaterThanOrEqual(190);
}, 60_000);

test("a full backlog fails the recording and tells the driver", async () => {
  const dashboard = await harness.connectClient();
  const since = await latestSessionId();
  const source = replaySource({ stride: 2, from: 200, to: 1_600, freeRoam: [200, 1_000], maxPendingFrames: 20 });
  const ended = harness.replayEnds();
  source.launch();
  await harness.until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
  await withDatabaseWrite(() => ended);
  await harness.until(() => dashboard.failures.length > 0);
  expect(dashboard.failures[0]!.sessionId).toBeGreaterThan(since);
  await source.shutDown();
  await dashboard.close();
}, 60_000);

test("a crashed worker restarts, telemetry returns and the finished lap stays readable", async () => {
  harness.errors.length = 0;
  const dashboard = await harness.connectClient();
  const since = await latestSessionId();
  const source = replaySource(TWO_LAPS);
  setLiveIssuesEnabled(true);
  source.launch();
  try {
    await harness.until(async () => (await db.select({ id: laps.id }).from(laps).where(gt(laps.sessionId, since)).all()).length > 0);
    await Bun.sleep(500);
    await dashboard.takeFrames();
    const crashedAt = Date.now();
    harness.crashWorker();
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live, liveIssues, at }) => live && liveIssues && at > crashedAt + 500));
    expect(harness.errors.join("\n")).toContain("Worker exited unexpectedly");
  } finally {
    setLiveIssuesEnabled(false);
    await source.shutDown();
    await dashboard.close();
  }
  await runSessionCaptureMaintenanceNow();
  const recorded = await harness.recordedSince(since);
  expect(recorded).toHaveLength(2);
  expect(recorded[0]!.laps.map(({ lapNumber }) => lapNumber)).toEqual([1]);
  expect(recorded[0]!.packets.length).toBeGreaterThan(300);
}, 60_000);

test("a game relaunched while its last recording closes starts a new session", async () => {
  const dashboard = await harness.connectClient();
  const host = replaySource({ stride: 1, from: 200, to: 3_000 });
  host.launch();
  try {
    await harness.until(() => getActiveStrategySessionId() !== null && isSessionActive());
    const firstSession = getActiveStrategySessionId();
    host.setGames([]);
    host.setGames(["ac-evo"]);
    await harness.until(() => {
      const session = getActiveStrategySessionId();
      return session !== null && session !== firstSession && isRecordingSession(session);
    });
    await dashboard.takeFrames();
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
  } finally {
    await host.shutDown();
    await dashboard.close();
  }
  expect(getActiveStrategySessionId()).toBeNull();
  expect(await host.getDebugBuffers("ac-evo")).toBeNull();
}, 60_000);

test("switching to another game closes the first game's session", async () => {
  const host = replaySource({ stride: 1, from: 200, to: 3_000 });
  host.launch();
  try {
    await harness.until(() => getActiveStrategySessionId() !== null && isSessionActive());
    const first = getActiveStrategySessionId()!;
    host.setGames(["acc"]);
    await harness.until(async () => {
      const latest = await db.select().from(sessions).orderBy(desc(sessions.id)).limit(1).get();
      return latest!.id > first && latest!.gameId === "acc" && isRecordingSession(latest!.id);
    });
    expect(isRecordingSession(first)).toBe(false);
    expect((await getSessionTelemetry(first, "ac-evo")).length).toBeGreaterThan(0);
  } finally {
    await host.shutDown();
  }
}, 60_000);

test("a racing line requested on the worker is built by the main thread's pool, and a failed build does not block the next", async () => {
  const requested: RacingLineBuildJob[] = [];
  const racingLineJob: WorkerJob<RacingLineBuildJob, PersonalRacingLine> = {
    token: racingLineToken,
    prepareLap: true,
    run(job) {
      requested.push(job);
      if (job.trackId === "relay-fails") throw new Error("solve failed");
      return { status: "insufficient-data", reason: "too-few-laps" };
    },
  };
  runWorkerJobsInline([racingLineJob]);
  const host = replaySource({ stride: 1, from: 200, to: 3_000 });
  host.launch();
  try {
    await harness.until(isSessionActive);
    harness.requestRacingLine("relay-fails", "relay-car");
    harness.requestRacingLine("relay-builds", "relay-car");
    await harness.until(async () => (await getRacingLineCache("ac-evo", "relay-builds", "relay-car")) !== null);
    expect(requested.filter(({ trackId }) => trackId.startsWith("relay-")).map(({ gameId, trackId, lapIds }) => ({ gameId, trackId, lapIds }))).toEqual([
      { gameId: "ac-evo", trackId: "relay-fails", lapIds: [] },
      { gameId: "ac-evo", trackId: "relay-builds", lapIds: [] },
    ]);
    expect(await getRacingLineCache("ac-evo", "relay-fails", "relay-car")).toBeNull();
  } finally {
    await host.shutDown();
    runWorkerJobsInline(null);
    const filePath = await deleteRacingLineCache({ gameId: "ac-evo", trackId: "relay-builds", carId: "relay-car" });
    if (filePath) await removeRacingLineSvg(filePath);
  }
}, 60_000);
