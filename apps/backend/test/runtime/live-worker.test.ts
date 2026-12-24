import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { and, asc, eq, gt } from "drizzle-orm";
import { client, db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { getSessionTelemetry } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { runSessionCaptureMaintenanceNow } from "@raceiq/backend-core/session-capture/compressor";
import { flushSessionRecorder, isRecordingSession, isSessionActive, setLiveIssuesEnabled } from "@raceiq/backend-core/telemetry/live-pipeline";
import { AcEvoSharedMemoryReader } from "@raceiq/game-ac-evo/shared-memory";
import { getActiveStrategySessionId } from "@raceiq/race-strategy-core/server";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { initServerGameAdapters } from "../../src/games/init";
import { AcEvoLiveWorkerSource } from "../../src/live-worker/host";
import app from "../../src/routes/index";
import { createHttpAccess } from "../../src/runtime/http-access";
import { startHttpServer } from "../../src/runtime/http-server";
import { REPLAY_CHANNEL, replayFrames, type ReplayPlan } from "./fixtures/live-worker-replay";

const LAP_ONE_END = 7_035;
const LAP_TWO_END = 13_469;
const TWO_LAPS: ReplayPlan = { stride: 20, to: LAP_TWO_END + 1_000 };

let server: ReturnType<typeof startHttpServer>;
const channel = new BroadcastChannel(REPLAY_CHANNEL);
const errors: string[] = [];
const errorLog = spyOn(console, "error").mockImplementation((...args) => { errors.push(args.join(" ")); });

beforeAll(async () => {
  initServerGameAdapters();
  registerDriverProfileLapNotifier(() => {});
  server = startHttpServer({ app, port: 0, staticDir: null, devPublicDir: null, access: await createHttpAccess({ NODE_ENV: "production" }) });
});
afterAll(() => {
  errorLog.mockRestore();
  channel.close();
  server.stop(true);
});

function replaySource(plan: ReplayPlan): AcEvoLiveWorkerSource {
  return new AcEvoLiveWorkerSource({
    mainHttpPort: server.port!,
    createWorker: (data) => new Worker(new URL("./fixtures/live-worker-replay-entry.ts", import.meta.url), { workerData: { ...data, plan } }),
  });
}

function replayEnds(): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  channel.onmessage = ({ data }) => { if (data === "exhausted") resolve(); };
  return promise;
}

async function latestSessionId(): Promise<number> {
  return Math.max(0, ...(await db.select({ id: sessions.id }).from(sessions).all()).map(({ id }) => id));
}

async function recordedSince(sessionId: number) {
  const rows = await db.select().from(sessions).where(and(eq(sessions.gameId, "ac-evo"), gt(sessions.id, sessionId))).orderBy(asc(sessions.id)).all();
  return Promise.all(rows.map(async (session) => ({
    session,
    identity: { carId: session.carId, trackId: session.trackId, sessionType: session.sessionType },
    laps: (await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(asc(laps.id)).all()).map((lap) => ({
      lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, invalidReason: lap.invalidReason,
      sectorTimes: lap.sectorTimes, nativeSectorTimes: lap.nativeSectorTimes, classification: lap.classification, rawFrameCount: lap.rawFrameCount,
    })),
    packets: (await getSessionTelemetry(session.id, "ac-evo")).map((packet) => [packet.LapNumber, packet.CurrentLap, packet.Speed, packet.PositionX, packet.PositionZ]),
  })));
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
  return recordedSince(since);
}

async function recordOnWorker(plan: ReplayPlan) {
  const since = await latestSessionId();
  const source = replaySource(plan);
  const ended = replayEnds();
  source.start();
  await ended;
  await source.stop();
  return recordedSince(since);
}

interface ReceivedFrame {
  at: number;
  live: boolean;
  liveIssues: boolean;
}

async function connectClient() {
  const thread = new Worker(new URL("./fixtures/live-worker-client.ts", import.meta.url), { workerData: { port: server.port } });
  const failures: { sessionId: number; error: string }[] = [];
  thread.on("message", (message) => { if (message.type === "recording-failed") failures.push(message); });
  await once(thread, "message");
  return {
    failures,
    async takeFrames(): Promise<ReceivedFrame[]> {
      const { promise, resolve } = Promise.withResolvers<ReceivedFrame[]>();
      const listener = (message: { type: string; frames: ReceivedFrame[] }) => {
        if (message.type !== "frames") return;
        thread.off("message", listener);
        resolve(message.frames);
      };
      thread.on("message", listener);
      thread.postMessage("take");
      return promise;
    },
    close: () => thread.terminate(),
  };
}

async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 20_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`Condition not met; errors: ${errors.join("\n")}`);
    await Bun.sleep(50);
  }
}

function blockThisThread(durationMs: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, durationMs);
}

test("the worker saves the same laps and recording as the main-thread path", async () => {
  const expected = await recordOnMain(TWO_LAPS);
  const actual = await recordOnWorker(TWO_LAPS);
  expect(expected).toHaveLength(1);
  expect(expected[0]!.laps.filter(({ lapTime }) => lapTime > 0).length).toBeGreaterThanOrEqual(2);
  expect(actual.map(({ identity, laps, packets }) => ({ identity, laps, packets }))).toEqual(expected.map(({ identity, laps, packets }) => ({ identity, laps, packets })));
}, 120_000);

test("frames keep arriving while the main thread is blocked", async () => {
  const dashboard = await connectClient();
  const source = replaySource({ stride: 1, from: 200, to: 3_000 });
  source.start();
  try {
    await until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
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
    await source.stop();
    await dashboard.close();
  }
}, 60_000);

test("a lap save that waits for the database loses, repeats and reorders nothing", async () => {
  const expected = await recordOnMain(TWO_LAPS);
  const since = await latestSessionId();
  const dashboard = await connectClient();
  const source = replaySource(TWO_LAPS);
  const ended = replayEnds();
  source.start();
  await until(async () => (await latestSessionId()) > since);
  await withDatabaseWrite(async () => {
    await dashboard.takeFrames();
    await Bun.sleep(5_000);
    const arrivals = (await dashboard.takeFrames()).map(({ at }) => at);
    expect(Math.max(...arrivals.slice(1).map((at, index) => at - arrivals[index]!))).toBeLessThanOrEqual(150);
  });
  await ended;
  await source.stop();
  await dashboard.close();
  const actual = await recordedSince(since);
  expect(actual.map(({ identity, laps, packets }) => ({ identity, laps, packets }))).toEqual(expected.map(({ identity, laps, packets }) => ({ identity, laps, packets })));
}, 120_000);

test("a lap the database rejects is reported and later laps are still saved", async () => {
  errors.length = 0;
  const dashboard = await connectClient();
  await client.execute("CREATE TRIGGER reject_first_lap BEFORE INSERT ON laps WHEN NEW.lap_number = 1 BEGIN SELECT RAISE(ABORT, 'rejected by test'); END");
  try {
    const [recorded] = await recordOnWorker(TWO_LAPS);
    expect(recorded!.laps.map(({ lapNumber }) => lapNumber)).not.toContain(1);
    expect(recorded!.laps.map(({ lapNumber }) => lapNumber)).toContain(2);
    expect(errors.join("\n")).toContain("rejected by test");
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
  const dashboard = await connectClient();
  const since = await latestSessionId();
  const source = replaySource({ stride: 2, from: 200, to: 1_600, freeRoam: [200, 1_000], maxPendingFrames: 20 });
  const ended = replayEnds();
  source.start();
  await until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
  await withDatabaseWrite(() => ended);
  await until(() => dashboard.failures.length > 0);
  expect(dashboard.failures[0]!.sessionId).toBeGreaterThan(since);
  await source.stop();
  await dashboard.close();
}, 60_000);

test("a crashed worker restarts, telemetry returns and the finished lap stays readable", async () => {
  errors.length = 0;
  const dashboard = await connectClient();
  const since = await latestSessionId();
  const source = replaySource(TWO_LAPS);
  setLiveIssuesEnabled(true);
  source.start();
  try {
    await until(async () => (await db.select({ id: laps.id }).from(laps).where(gt(laps.sessionId, since)).all()).length > 0);
    await Bun.sleep(500);
    await dashboard.takeFrames();
    const crashedAt = Date.now();
    channel.postMessage("crash");
    await until(async () => (await dashboard.takeFrames()).some(({ live, liveIssues, at }) => live && liveIssues && at > crashedAt + 500));
    expect(errors.join("\n")).toContain("Worker exited unexpectedly");
  } finally {
    setLiveIssuesEnabled(false);
    await source.stop();
    await dashboard.close();
  }
  await runSessionCaptureMaintenanceNow();
  const recorded = await recordedSince(since);
  expect(recorded).toHaveLength(2);
  expect(recorded[0]!.laps.map(({ lapNumber }) => lapNumber)).toEqual([1]);
  expect(recorded[0]!.packets.length).toBeGreaterThan(300);
}, 60_000);

test("a game relaunched while its last recording closes keeps the new worker attached", async () => {
  const dashboard = await connectClient();
  const plan: ReplayPlan = { stride: 1, from: 200, to: 3_000 };
  const first = replaySource(plan);
  const second = replaySource(plan);
  first.start();
  try {
    await until(() => getActiveStrategySessionId() !== null && isSessionActive());
    const firstSession = getActiveStrategySessionId();
    const firstStopped = first.stop();
    second.start();
    await firstStopped;
    await until(() => {
      const session = getActiveStrategySessionId();
      return session !== null && session !== firstSession && isRecordingSession(session);
    });
    await dashboard.takeFrames();
    await until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
  } finally {
    await first.stop();
    await second.stop();
    await dashboard.close();
  }
  expect(getActiveStrategySessionId()).toBeNull();
  expect(await second.getDebugBuffers()).toBeNull();
}, 60_000);
