import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { gt } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import { getSessionTelemetry } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { runSessionCaptureMaintenanceNow } from "@raceiq/backend-core/session-capture/compressor";
import { flushSessionRecorder, isRecordingSession, isSessionActive } from "@raceiq/backend-core/telemetry/live-pipeline";
import { accBroadcastCapture } from "@raceiq/game-acc/broadcast-capture";
import { AccBroadcastClient } from "@raceiq/game-acc/broadcast-client";
import { AccSharedMemoryReader } from "@raceiq/game-acc/shared-memory";
import {
  isLiveSocketAdvertisementMessageV1, isLiveTelemetryFrameMessageV1, type LiveTelemetryFrameMessageV1,
} from "@raceiq/shared/telemetry/live/contracts";
import { createHttpAccess } from "../../../src/runtime/http-access";
import { startHttpServer } from "../../../src/runtime/http-server";
import type { LiveWorkerHost } from "../../../src/live-worker/host";
import {
  METRES_PER_TICK, PLAYER, PLAYER_CAR, RIVAL, RIVAL_CAR, RIVAL_LEAD_M, withBroadcastServer,
} from "../../support/runtime/acc-broadcast-server";
import { AccReplayReader, accReplayFrames, type AccReplayPlan } from "../../support/runtime/live-worker-acc-replay";
import { WORKER_BLOCK_MS } from "../../support/runtime/live-worker-channel";
import { FRAMES_WHILE_BLOCKED, latestSessionId, startLiveWorkerHarness } from "../../support/runtime/live-worker-harness";

const LAP_TWO_END = 12_658;
const TWO_LAPS: AccReplayPlan = { stride: 20, to: LAP_TWO_END + 1_000 };
const ON_TRACK: AccReplayPlan = { stride: 4, from: 3_000, to: 5_400 };

/** Long enough for tests that stop the source themselves. */
const LONG_RUN: AccReplayPlan = { stride: 1, from: 3_000, to: 10_000 };
/** Main repeats the running games every 2 s; the tests do not wait that long. */
const KEEP_ALIVE_MS = 250;

let harness: Awaited<ReturnType<typeof startLiveWorkerHarness>>;
type Recorded = Awaited<ReturnType<typeof harness.recordedSince>>;
let mainThread: Recorded;

beforeAll(async () => {
  harness = await startLiveWorkerHarness("acc");
  mainThread = await recordOnMain(TWO_LAPS);
});
afterEach(() => harness.stopHosts());
afterAll(() => harness.close());

function replaySource(plan: AccReplayPlan): LiveWorkerHost {
  const host = harness.createHost(new URL("../../support/runtime/live-worker-acc-entry.ts", import.meta.url), plan);
  host.setGames(["acc"]);
  return host;
}

/** Records on this thread through the reader used when the worker is switched off. */
async function recordOnMain(plan: AccReplayPlan): Promise<Recorded> {
  const since = await latestSessionId();
  const memoryReader = new AccReplayReader(accReplayFrames(plan));
  const reader = new AccSharedMemoryReader({ ports: backendGameHostPorts, memoryReader });
  reader.start();
  await memoryReader.exhausted;
  await reader.stop();
  await flushSessionRecorder();
  return harness.recordedSince(since);
}

async function recordOnWorker(plan: AccReplayPlan): Promise<Recorded> {
  const since = await latestSessionId();
  const source = replaySource(plan);
  const ended = harness.replayEnds();
  source.launch();
  await ended;
  await source.shutDown();
  return harness.recordedSince(since);
}

async function lapSavedSince(sessionId: number): Promise<boolean> {
  return (await db.select({ id: laps.id }).from(laps).where(gt(laps.sessionId, sessionId)).all()).length > 0;
}

function lapResult({ lapNumber, lapTime, isValid, invalidReason, sectorTimes, nativeSectorTimes }: Recorded[number]["laps"][number]) {
  return { lapNumber, lapTime, isValid, invalidReason, sectorTimes, nativeSectorTimes };
}

test("the worker saves the same ACC laps and recording as the main-thread path", async () => {
  const actual = await recordOnWorker(TWO_LAPS);
  expect(mainThread).toHaveLength(1);
  expect(mainThread[0]!.laps.filter(({ lapTime }) => lapTime > 0).length).toBeGreaterThanOrEqual(2);
  expect(mainThread[0]!.packets.length).toBeGreaterThan(600);
  expect(actual.map(({ identity, laps, packets }) => ({ identity, laps, packets }))).toEqual(mainThread.map(({ identity, laps, packets }) => ({ identity, laps, packets })));
}, 60_000);

test("ACC frames keep arriving while the main thread is blocked", async () => {
  const dashboard = await harness.connectClient();
  const source = replaySource({ stride: 1, from: 3_000, to: 6_500 });
  source.launch();
  try {
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
    await Bun.sleep(1_000);
    expect(dashboard.newLiveFramesWhileBlocked(FRAMES_WHILE_BLOCKED)).toBeGreaterThanOrEqual(FRAMES_WHILE_BLOCKED);
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
}, 60_000);

test("a crashed ACC worker restarts, frames return and the finished lap is kept", async () => {
  harness.errors.length = 0;
  const dashboard = await harness.connectClient();
  const since = await latestSessionId();
  const source = replaySource(TWO_LAPS);
  source.launch();
  try {
    await harness.until(() => harness.hasReadableLapSince(since));
    await dashboard.takeFrames();
    const crashedAt = Date.now();
    harness.crashWorker();
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live, at }) => live && at > crashedAt + 500));
    expect(harness.errors.join("\n")).toContain("Worker exited unexpectedly");
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
  await runSessionCaptureMaintenanceNow();
  const recorded = await harness.recordedSince(since);
  expect(recorded).toHaveLength(2);
  const [crashed] = recorded;
  expect(crashed!.laps.length).toBeGreaterThan(0);
  expect(crashed!.laps.map(lapResult)).toEqual(mainThread[0]!.laps.slice(0, crashed!.laps.length).map(lapResult));
  expect(crashed!.packets.length).toBeGreaterThan(300);
  expect(crashed!.packets).toEqual(mainThread[0]!.packets.slice(0, crashed!.packets.length));
}, 60_000);

test("quitting ACC mid-lap closes the session and keeps everything read so far", async () => {
  const since = await latestSessionId();
  const source = replaySource(TWO_LAPS);
  source.launch();
  try {
    await harness.until(() => lapSavedSince(since));
    const sessionId = await latestSessionId();
    await harness.until(() => isSessionActive() && isRecordingSession(sessionId));
    source.setGames([]);
    await harness.until(() => !isSessionActive() && !isRecordingSession(sessionId));
  } finally {
    await source.shutDown();
  }
  const recorded = await harness.recordedSince(since);
  expect(recorded).toHaveLength(1);
  const [quit] = recorded;
  expect(lapResult(quit!.laps[0]!)).toEqual(lapResult(mainThread[0]!.laps[0]!));
  expect(quit!.packets.length).toBeGreaterThan(300);
  expect(quit!.packets.length).toBeLessThan(mainThread[0]!.packets.length);
  expect(quit!.packets).toEqual(mainThread[0]!.packets.slice(0, quit!.packets.length));
}, 60_000);

test("debug buffers from the worker hold the replayed ACC frame", async () => {
  const plan: AccReplayPlan = { stride: 4, from: 3_000, to: 3_400 };
  const source = replaySource(plan);
  const ended = harness.replayEnds();
  source.launch();
  try {
    await ended;
    const buffers = await source.getDebugBuffers("acc");
    const last = accReplayFrames(plan).at(-1)!;
    for (const page of ["physics", "graphics", "staticData"] as const) {
      expect(Buffer.isBuffer(buffers![page])).toBe(true);
      expect(buffers![page].equals(last[page])).toBe(true);
    }
  } finally {
    await source.shutDown();
  }
  expect(await source.getDebugBuffers("acc")).toBeNull();
}, 60_000);

/** Collects whole frames from `/ws` and, separately, from the worker's own socket. */
async function collectFrames() {
  const server = startHttpServer({
    app: { fetch: () => new Response(null, { status: 404 }) },
    port: 0, staticDir: null, devPublicDir: null, access: await createHttpAccess({ NODE_ENV: "production" }),
  });
  const fromMain: LiveTelemetryFrameMessageV1[] = [];
  const fromWorker: LiveTelemetryFrameMessageV1[] = [];
  const sockets: WebSocket[] = [];
  const open = (port: number, frames: LiveTelemetryFrameMessageV1[]): WebSocket => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    sockets.push(socket);
    socket.onmessage = ({ data }) => {
      const message: unknown = JSON.parse(String(data));
      if (isLiveTelemetryFrameMessageV1(message)) frames.push(message);
      else if (isLiveSocketAdvertisementMessageV1(message) && message.port !== null) open(message.port, fromWorker);
    };
    return socket;
  };
  const main = open(server.port!, fromMain);
  const { promise: connected, resolve, reject } = Promise.withResolvers<void>();
  main.onopen = () => resolve();
  main.onerror = () => reject(new Error("Dashboard socket failed to open"));
  await connected;
  return {
    fromMain,
    fromWorker,
    close(): void {
      for (const socket of sockets) socket.close();
      void server.stop(true);
    },
  };
}

function publishedOpponents(frames: readonly LiveTelemetryFrameMessageV1[]) {
  const available = frames.filter(({ context }) => context.opponentSource?.state === "available");
  return {
    frameCount: available.length,
    source: available[0]?.context.opponentSource,
    radarCars: [...new Set(available.flatMap(({ context }) => context.radar?.cars.map(({ id }) => id) ?? []))],
  };
}

async function recordedOpponents([recorded]: Recorded) {
  const packets = await getSessionTelemetry(recorded!.session.id, "acc");
  const available = packets.flatMap(({ acc }) => acc?.broadcastSource?.state === "available" ? [acc] : []);
  const grids = new Set(available.map((acc) => JSON.stringify({
    sessionIndex: acc.broadcastSessionIndex, sessionType: acc.broadcastSessionType, phase: acc.broadcastPhase,
    playerCarIndex: acc.broadcastPlayerCarIndex, carIndex: acc.broadcastCarIndex, driverName: acc.broadcastDriverName,
    carClassId: acc.broadcastCarClassId, position: acc.broadcastPosition, pitStatus: acc.broadcastPitStatus,
    speed: acc.broadcastSpeed, lastLapTime: acc.broadcastLastLapTime, bestLapTime: acc.broadcastBestLapTime,
  })));
  return {
    states: new Set(packets.map(({ acc }) => acc?.broadcastSource?.state)),
    grids: [...grids].map((grid): Record<string, unknown> => JSON.parse(grid)),
    ticks: available.map(({ broadcastLapsComplete }) => [...broadcastLapsComplete!]),
    positionsX: available.map(({ broadcastPositionX }) => [...broadcastPositionX!]),
  };
}

test("ACC broadcast opponents reach published and recorded frames as on the main-thread path", async () => {
  const main = await withBroadcastServer(async ({ port }) => {
    const dashboard = await collectFrames();
    const client = new AccBroadcastClient({ host: "127.0.0.1", port, capture: accBroadcastCapture });
    try {
      await client.start();
      const recorded = await recordOnMain(ON_TRACK);
      return { recorded, published: publishedOpponents(dashboard.fromMain) };
    } finally {
      await client.stop();
      dashboard.close();
    }
  });
  const worker = await withBroadcastServer(async () => {
    const dashboard = await collectFrames();
    try {
      const recorded = await recordOnWorker(ON_TRACK);
      return { recorded, published: publishedOpponents(dashboard.fromWorker) };
    } finally {
      dashboard.close();
    }
  });

  const [expected, actual] = [await recordedOpponents(main.recorded), await recordedOpponents(worker.recorded)];
  expect(expected.grids).toHaveLength(1);
  expect(expected.grids[0]).toMatchObject({
    sessionType: "race", playerCarIndex: PLAYER_CAR, carIndex: [PLAYER_CAR, RIVAL_CAR], driverName: ["Player", "Rival"], position: [1, 2],
  });
  expect(actual.grids).toEqual(expected.grids);
  expect(worker.recorded.map(({ identity, packets }) => ({ identity, packets }))).toEqual(main.recorded.map(({ identity, packets }) => ({ identity, packets })));

  for (const { states, ticks, positionsX } of [expected, actual]) {
    expect(states.has("malformed")).toBe(false);
    expect(positionsX).toEqual(ticks.map(([player, rival]) => [player! * METRES_PER_TICK, rival! * METRES_PER_TICK + RIVAL_LEAD_M]));
    for (const car of [0, 1]) {
      const seen = ticks.map((row) => row[car]!);
      expect(seen).toEqual(seen.toSorted((a, b) => a - b));
      expect(new Set(seen).size).toBeGreaterThan(20);
    }
  }
  for (const { published } of [main, worker]) {
    expect(published.frameCount).toBeGreaterThan(50);
    expect(published.source).toEqual({ source: "acc-broadcast", state: "available", reasonCode: "ready" });
    expect(published.radarCars).toEqual([String(RIVAL_CAR)]);
  }
}, 60_000);

/** Runs the worker while main keeps naming ACC as the running game. */
async function withWorker(plan: AccReplayPlan, use: (view: {
  frameCount(): number;
  reason(): string | undefined;
}) => Promise<void>): Promise<void> {
  const dashboard = await collectFrames();
  const source = replaySource(plan);
  const keepAlive = setInterval(() => source.setGames(["acc"]), KEEP_ALIVE_MS);
  source.launch();
  try {
    await use({
      frameCount: () => dashboard.fromWorker.length,
      reason: () => dashboard.fromWorker.at(-1)?.context.opponentSource?.reasonCode,
    });
  } finally {
    clearInterval(keepAlive);
    await source.shutDown();
    dashboard.close();
  }
}

test("opponent names never carry another car's timing when the list, a car index or the session changes", async () => {
  const newcomer = { ...RIVAL, carModel: 2, lastName: "Newcomer", kmh: 200 };
  const nextSession = { ...RIVAL, lastName: "NextSession", kmh: 250 };
  const restarted = { ...RIVAL, lastName: "Restarted", kmh: 100 };
  const kmhByName = new Map([PLAYER, RIVAL, newcomer, nextSession, restarted].map(({ lastName, kmh }) => [lastName, kmh]));
  const since = await latestSessionId();
  await withBroadcastServer((server) => withWorker(LONG_RUN, async ({ reason }) => {
    const rowsRecorded = async (): Promise<void> => {
      await harness.until(() => reason() === "ready");
      await Bun.sleep(500);
    };
    await rowsRecorded();
    server.replaceCars([RIVAL, PLAYER]);
    await rowsRecorded();
    server.replaceCars([PLAYER, newcomer]);
    await rowsRecorded();
    for (const [car, restart] of [[nextSession, false], [restarted, true]] as const) {
      const requests = server.entryListRequests;
      server.startSession([PLAYER, car], { restart });
      await harness.until(() => server.entryListRequests > requests);
      await rowsRecorded();
    }
  }));

  const names = new Set<string>();
  for (const { session } of await harness.recordedSince(since)) {
    for (const { acc } of await getSessionTelemetry(session.id, "acc")) {
      if (acc?.broadcastSource?.state !== "available") continue;
      acc.broadcastDriverName!.forEach((name, index) => {
        names.add(name);
        expect([name, Math.round(acc.broadcastSpeed![index]! * 3.6)]).toEqual([name, kmhByName.get(name)!]);
      });
    }
  }
  expect([...names].sort()).toEqual([...kmhByName.keys()].sort());
}, 60_000);

test("player frames continue while ACC refuses, goes silent and returns, and opponents recover alone", async () => {
  await withBroadcastServer(async (server) => {
    server.accepting = false;
    await withWorker(LONG_RUN, async ({ frameCount, reason }) => {
      const framesContinue = async (): Promise<void> => {
        const before = frameCount();
        await harness.until(() => frameCount() > before + FRAMES_WHILE_BLOCKED);
      };
      await harness.until(() => reason() === "not-registered");
      await framesContinue();

      server.accepting = true;
      await harness.until(() => reason() === "ready");

      server.responding = false;
      await harness.until(() => reason() === "source-timeout");
      await framesContinue();
      await harness.until(() => reason() === "not-registered");
      await framesContinue();

      server.responding = true;
      await harness.until(() => reason() === "ready");
      expect(server.acceptedConnections).toBe(2);
    });
  });
}, 60_000);

test("twenty starts and stops leave no registration behind", async () => {
  await withBroadcastServer(async (server) => {
    const source = replaySource(LONG_RUN);
    source.launch();
    for (let cycle = 1; cycle <= 20; cycle++) {
      source.setGames(["acc"]);
      await harness.until(() => server.openConnections === 1);
      source.setGames([]);
      await harness.until(() => server.openConnections === 0);
      expect([server.acceptedConnections, server.unregisteredConnections]).toEqual([cycle, cycle]);
    }
    await source.shutDown();
  });
}, 60_000);

// Measures whether acquisition needs its own thread (ADR 0031). It reports the current limit, so it does not run by default.
test.skipIf(process.env.RACEIQ_ACC_BLOCKED_THREAD !== "1")("a live worker blocked for 2 s loses no player frame", async () => {
  const since = await latestSessionId();
  const source = replaySource({ stride: 1, from: 3_000, to: 3_800, realtime: true });
  const ended = harness.replayEnds();
  const dashboard = await harness.connectClient();
  source.launch();
  try {
    await harness.until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
    await Bun.sleep(1_000);
    harness.blockWorker();
    await Bun.sleep(100);
    const askedAt = performance.now();
    await source.getDebugBuffers("acc");
    expect(performance.now() - askedAt).toBeGreaterThan(WORKER_BLOCK_MS / 2);
    await ended;
  } finally {
    await source.shutDown();
    await dashboard.close();
  }
  const [recorded] = await harness.recordedSince(since);
  const times = (await getSessionTelemetry(recorded!.session.id, "acc")).map(({ TimestampMS }) => TimestampMS);
  const longestGapMs = Math.max(...times.slice(1).map((time, index) => time - times[index]!));
  console.log(`Longest gap between recorded frames: ${longestGapMs} ms over ${times.length} frames`);
  expect(longestGapMs).toBeLessThan(100);
}, 60_000);
