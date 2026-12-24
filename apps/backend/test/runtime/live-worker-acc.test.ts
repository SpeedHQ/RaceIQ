import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import dgram from "node:dgram";
import { once } from "node:events";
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
import { createHttpAccess } from "../../src/runtime/http-access";
import { startHttpServer } from "../../src/runtime/http-server";
import type { LiveWorkerHost } from "../../src/live-worker/host";
import { AccReplayReader, accReplayFrames, type AccReplayPlan } from "./fixtures/live-worker-acc-replay";
import { blockThisThread, latestSessionId, startLiveWorkerHarness } from "./fixtures/live-worker-harness";

const LAP_TWO_END = 12_658;
const TWO_LAPS: AccReplayPlan = { stride: 20, to: LAP_TWO_END + 1_000 };
const ON_TRACK: AccReplayPlan = { stride: 4, from: 3_000, to: 5_400 };

const PLAYER_CAR = 1053;
const RIVAL_CAR = 1054;
const CONNECTION_ID = 42;
const NO_LAP_TIME = 0x7fffffff;
const METRES_PER_TICK = 10;
const RIVAL_LEAD_M = 8;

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
  const host = harness.createHost("./live-worker-acc-entry.ts", plan);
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
    await dashboard.takeFrames();
    const blockedAt = Date.now();
    blockThisThread(500);
    const unblockedAt = Date.now();
    const arrivals = (await dashboard.takeFrames()).filter(({ live, at }) => live && at > blockedAt && at < unblockedAt).map(({ at }) => at);
    const moments = [blockedAt, ...arrivals, unblockedAt];
    expect(Math.max(...moments.slice(1).map((at, index) => at - moments[index]!))).toBeLessThanOrEqual(100);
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
    await harness.until(() => lapSavedSince(since));
    await Bun.sleep(1_000);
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
  expect(crashed!.laps.map(lapResult)).toEqual([lapResult(mainThread[0]!.laps[0]!)]);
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

function realtimeUpdate(): Buffer {
  const datagram = Buffer.alloc(48);
  datagram[0] = 2;
  datagram.writeUInt16LE(3, 3);
  datagram[5] = 10;
  datagram[6] = 5;
  datagram.writeInt32LE(PLAYER_CAR, 15);
  datagram.writeInt32LE(NO_LAP_TIME, 35);
  return datagram;
}

/** The lap count carries the tick, so each row shows which update it came from. */
function realtimeCarUpdate(carIndex: number, position: number, tick: number): Buffer {
  const datagram = Buffer.alloc(77);
  datagram[0] = 3;
  datagram.writeUInt16LE(carIndex, 1);
  datagram[5] = 1;
  datagram[6] = 4;
  datagram.writeFloatLE(tick * METRES_PER_TICK + (carIndex === RIVAL_CAR ? RIVAL_LEAD_M : 0), 7);
  datagram[19] = 1;
  datagram.writeUInt16LE(carIndex === RIVAL_CAR ? 150 : 144, 20);
  datagram.writeUInt16LE(position, 22);
  datagram.writeUInt16LE(tick, 32);
  for (const [offset, lapTimeMs] of [[38, 90_000 + position], [51, 91_000 + position], [64, 30_000]] as const) {
    datagram.writeInt32LE(lapTimeMs, offset);
    datagram.writeUInt16LE(carIndex, offset + 4);
  }
  return datagram;
}

function entryList(): Buffer {
  const datagram = Buffer.alloc(11);
  datagram[0] = 4;
  datagram.writeInt32LE(CONNECTION_ID, 1);
  datagram.writeUInt16LE(2, 5);
  datagram.writeUInt16LE(PLAYER_CAR, 7);
  datagram.writeUInt16LE(RIVAL_CAR, 9);
  return datagram;
}

function entryListCar(carIndex: number, carModel: number, lastName: string): Buffer {
  const datagram = Buffer.alloc(24 + lastName.length);
  datagram[0] = 6;
  datagram.writeUInt16LE(carIndex, 1);
  datagram[3] = carModel;
  datagram.writeInt32LE(carIndex, 6);
  datagram[14] = 1;
  datagram.writeUInt16LE(lastName.length, 17);
  datagram.write(lastName, 19);
  return datagram;
}

/** Runs `use` while a local server answers the ACC Broadcasting protocol at the address in the environment. */
async function withBroadcastServer<T>(use: (port: number) => Promise<T>): Promise<T> {
  const socket = dgram.createSocket("udp4");
  let client: dgram.RemoteInfo | null = null;
  let tick = 0;
  const reply = (datagram: Buffer): void => { if (client) socket.send(datagram, client.port, client.address); };
  socket.on("message", (message, sender) => {
    if (message[0] === 1) {
      client = sender;
      reply(Buffer.from([1, CONNECTION_ID, 0, 0, 0, 1, 0, 0, 0]));
    } else if (message[0] === 10 && message.readInt32LE(1) === CONNECTION_ID) {
      reply(entryList());
      reply(entryListCar(PLAYER_CAR, 34, "Player"));
      reply(entryListCar(RIVAL_CAR, 59, "Rival"));
    }
  });
  // Windows reports a client that closed its socket as an error on this one.
  socket.on("error", () => {});
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  const ticker = setInterval(() => {
    tick++;
    reply(realtimeUpdate());
    reply(realtimeCarUpdate(PLAYER_CAR, 1, tick));
    reply(realtimeCarUpdate(RIVAL_CAR, 2, tick));
  }, 100);
  const { ACC_BROADCAST_HOST: previousHost, ACC_BROADCAST_PORT: previousPort } = process.env;
  const { port } = socket.address();
  process.env.ACC_BROADCAST_HOST = "127.0.0.1";
  process.env.ACC_BROADCAST_PORT = String(port);
  try {
    return await use(port);
  } finally {
    if (previousHost === undefined) delete process.env.ACC_BROADCAST_HOST;
    else process.env.ACC_BROADCAST_HOST = previousHost;
    if (previousPort === undefined) delete process.env.ACC_BROADCAST_PORT;
    else process.env.ACC_BROADCAST_PORT = previousPort;
    clearInterval(ticker);
    socket.close();
  }
}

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
  const main = await withBroadcastServer(async (port) => {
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
