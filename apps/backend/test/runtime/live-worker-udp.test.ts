import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { asc, gt } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import { resetParserState } from "@raceiq/backend-core/games/packet-dispatch";
import { setMirroredRunningGame } from "@raceiq/backend-core/games/running-game";
import { runSessionCaptureMaintenanceNow } from "@raceiq/backend-core/session-capture/compressor";
import { flushSessionRecorder, isRecordingSession, isSessionActive, processPacket } from "@raceiq/backend-core/telemetry/live-pipeline";
import { isForzaRaceOffPacket } from "@raceiq/game-fm-2023/parser";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import { UdpListener } from "../../src/runtime/udp-listener";
import { UdpReceiver, type UdpCounters } from "../../src/runtime/udp-receiver";
import { blockThisThread, latestSessionId, startLiveWorkerHarness } from "./fixtures/live-worker-harness";
import { bindUdp, closeUdp, freeUdpPort, LOOPBACK, startUdpSender } from "./fixtures/live-worker-udp-replay";

type Range = readonly [from: number, to: number];

interface UdpGame {
  gameId: "fm-2023" | "f1-2025";
  recording: string;
  /** Datagram ranges in the recording. */
  parity: Range;
  untilFinishedLap: Range;
  afterFinishedLap: Range;
  /** Identifies the simulator frame that sent the datagram. */
  frameOf(datagram: Buffer): number;
  /** Datagrams the parser recognises by header but cannot read. */
  malformed(datagrams: readonly Buffer[]): Buffer[];
}

const F1_EVENT_PACKET = 13;

const FORZA: UdpGame = {
  gameId: "fm-2023",
  recording: "packages/test-fixtures/artifacts/sessions/fm-2023-with-pitting.bin.gz",
  // The race clock restarts at 3_171, when the lights go out.
  parity: [3_200, 9_000],
  untilFinishedLap: [3_200, 8_600],
  afterFinishedLap: [8_600, 12_300],
  frameOf: (datagram) => datagram.readUInt32LE(4),
  malformed: () => [],
};
const F1: UdpGame = {
  gameId: "f1-2025",
  recording: "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz",
  parity: [27_000, 56_500],
  untilFinishedLap: [27_000, 29_500],
  afterFinishedLap: [29_500, 45_000],
  frameOf: (datagram) => datagram.readUInt32LE(19),
  malformed: (datagrams) => [datagrams.find((datagram) => datagram[6] === F1_EVENT_PACKET)!.subarray(0, 40)],
};

const FORZA_STINT: Range = [2_000, 4_000];
const FORZA_IN_PIT = 14_000;
const FORZA_PIT_STOP: Range = [2_000, 15_000];

const MAIN_BATCH = 100;
const WORKER_BATCH = 2_000;
const FRAMES_PER_SECOND = 60;

type Harness = Awaited<ReturnType<typeof startLiveWorkerHarness>>;
type Recorded = Awaited<ReturnType<Harness["recordedSince"]>>;

let game: UdpGame;
let harness: Harness;
let recording: Buffer[];

function useRecording(used: UdpGame): void {
  beforeAll(async () => {
    game = used;
    recording = readUdpDump(used.recording, Math.max(used.parity[1], used.afterFinishedLap[1], used === FORZA ? FORZA_PIT_STOP[1] : 0));
    harness = await startLiveWorkerHarness(used.gameId);
  });
  afterEach(() => setMirroredRunningGame(null));
  afterAll(() => harness.close());
}

const slice = ([from, to]: Range): Buffer[] => recording.slice(from, to);

function framesOf(datagrams: readonly Buffer[]): Buffer[][] {
  const frames: Buffer[][] = [];
  let current: number | null = null;
  for (const datagram of datagrams) {
    const frame = game.frameOf(datagram);
    if (frame === current) frames.at(-1)!.push(datagram);
    else frames.push([datagram]);
    current = frame;
  }
  return frames;
}

/**
 * Batches small enough to wait for. The main-thread path snapshots the lap as soon as a race-off
 * datagram arrives, so one never shares a batch with telemetry that would still be queued.
 */
function batchesOf(datagrams: readonly Buffer[], size: number): Buffer[][] {
  const batches: Buffer[][] = [];
  let raceOff: boolean | null = null;
  for (const datagram of datagrams) {
    const isRaceOff = isForzaRaceOffPacket(datagram);
    if (isRaceOff !== raceOff || batches.at(-1)!.length >= size) batches.push([]);
    batches.at(-1)!.push(datagram);
    raceOff = isRaceOff;
  }
  return batches;
}

const comparable = (recorded: Recorded) => recorded.map(({ identity, laps, packets }) => ({ identity, laps, packets }));
const totals = ({ totalPackets, droppedPackets, acceptedPackets }: UdpCounters) => ({ totalPackets, droppedPackets, acceptedPackets });
const isFinished = ({ lapTime, invalidReason }: { lapTime: number; invalidReason: string | null }) => lapTime > 0 && invalidReason !== "incomplete";
const finishedLaps = (recorded: Recorded) => recorded.flatMap(({ laps }) => laps).filter(isFinished);

function savedLapsSince(sessionId: number) {
  return db.select({ id: laps.id, sessionId: laps.sessionId, lapNumber: laps.lapNumber, lapTime: laps.lapTime, isValid: laps.isValid, invalidReason: laps.invalidReason })
    .from(laps).where(gt(laps.sessionId, sessionId)).orderBy(asc(laps.id)).all();
}

function expectDrivenOrder(packets: Recorded[number]["packets"]): void {
  const outOfOrder = packets.findIndex(([lap, time], index) => {
    if (index === 0) return false;
    const [previousLap, previousTime] = packets[index - 1]!;
    return lap! < previousLap! || (lap === previousLap && time! < previousTime!);
  });
  expect(outOfOrder).toBe(-1);
}

/** The listener compares the running game once a second, so it must have seen the game before it goes. */
async function closeGame(): Promise<void> {
  await Bun.sleep(1_500);
  setMirroredRunningGame(null);
  await harness.until(() => !isSessionActive());
}

/** Records on this thread, with the receiver `UdpListener` uses when the worker is switched off. */
async function recordOnMain(datagrams: readonly Buffer[], finish: () => Promise<void> = flushSessionRecorder) {
  const since = await latestSessionId();
  resetParserState(game.gameId);
  let processing = 0;
  const receiver = new UdpReceiver({
    ingest: async (...packet) => {
      processing++;
      try {
        await processPacket(...packet);
      } finally {
        processing--;
      }
    },
  });
  const listener = new UdpListener();
  listener.useSource(receiver);
  setMirroredRunningGame(game.gameId);
  const sender = startUdpSender();
  try {
    await listener.start(await freeUdpPort(), LOOPBACK);
    let sent = 0;
    for (const batch of batchesOf(datagrams, MAIN_BATCH)) {
      sent += batch.length;
      await sender.send(listener.port, [batch]);
      await harness.until(() => receiver.counters.totalPackets >= sent && processing === 0);
    }
    expect(receiver.counters.totalPackets).toBe(datagrams.length);
    await finish();
  } finally {
    await listener.stop();
    await sender.close();
  }
  return { recorded: await harness.recordedSince(since), counters: totals(receiver.counters), droppedPackets: listener.droppedPackets };
}

/** The listener reading through a live worker, as the server runs it. */
function launchOnWorker() {
  const host = harness.createHost("./live-worker-udp-entry.ts", null);
  const listener = new UdpListener();
  listener.useSource(host);
  setMirroredRunningGame(game.gameId);
  host.gameChanged(game.gameId);
  host.launch();
  const sender = startUdpSender();
  let sent = 0;
  return {
    host,
    listener,
    sender,
    /** Sends to the listener's port and waits until the worker has received everything. */
    async deliver(datagrams: readonly Buffer[]): Promise<void> {
      for (const batch of batchesOf(datagrams, WORKER_BATCH)) {
        sent += batch.length;
        await sender.send(listener.port, [batch]);
        await harness.until(() => host.counters.totalPackets >= sent);
      }
      expect(host.counters.totalPackets).toBe(sent);
    },
    async close(): Promise<void> {
      await sender.close();
      await listener.stop();
      await host.shutDown();
    },
  };
}

async function listenOnWorker() {
  const worker = launchOnWorker();
  try {
    await worker.listener.start(await freeUdpPort(), LOOPBACK);
  } catch (error) {
    await worker.close();
    throw error;
  }
  return worker;
}

for (const used of [FORZA, F1]) describe(used.gameId, () => {
  useRecording(used);

  test("the worker saves the same laps and recording as the main-thread path", async () => {
    const datagrams = slice(game.parity);
    const expected = await recordOnMain(datagrams);
    expect(finishedLaps(expected.recorded).length).toBeGreaterThanOrEqual(1);

    const since = await latestSessionId();
    const worker = await listenOnWorker();
    try {
      await worker.deliver(datagrams);
    } finally {
      await worker.close();
    }
    expect(comparable(await harness.recordedSince(since))).toEqual(comparable(expected.recorded));
  }, 120_000);

  test("frames keep arriving while the main thread is blocked", async () => {
    const warmUp = slice(game.untilFinishedLap);
    const frames = framesOf(slice(game.afterFinishedLap)).slice(0, 420);
    const since = await latestSessionId();
    const dashboard = await harness.connectClient();
    const worker = await listenOnWorker();
    try {
      await worker.deliver(warmUp);
      const sending = worker.sender.send(worker.listener.port, frames, FRAMES_PER_SECOND);
      await harness.until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
      await Bun.sleep(1_000);
      await dashboard.takeFrames();
      const blockedAt = Date.now();
      blockThisThread(500);
      const unblockedAt = Date.now();
      const arrivals = (await dashboard.takeFrames()).filter(({ live, at }) => live && at > blockedAt && at <= unblockedAt).map(({ at }) => at);
      const moments = [blockedAt, ...arrivals, unblockedAt];
      expect(Math.max(...moments.slice(1).map((at, index) => at - moments[index]!))).toBeLessThanOrEqual(100);

      await sending;
      const sent = warmUp.length + frames.flat().length;
      await harness.until(() => worker.host.counters.totalPackets >= sent);
      expect(worker.host.counters.totalPackets).toBe(sent);
    } finally {
      await worker.close();
      await dashboard.close();
    }
    const recorded = await harness.recordedSince(since);
    expect(recorded.at(-1)!.packets.length).toBeGreaterThan(frames.length);
    for (const { packets } of recorded) expectDrivenOrder(packets);
  }, 60_000);

  test("frames appear while the main thread is blocked as the session starts", async () => {
    const dashboard = await harness.connectClient();
    const worker = await listenOnWorker();
    try {
      await Bun.sleep(1_000);
      const sending = worker.sender.send(worker.listener.port, framesOf(slice(game.untilFinishedLap)).slice(-120), FRAMES_PER_SECOND);
      const blockedAt = Date.now();
      blockThisThread(1_000);
      const unblockedAt = Date.now();
      const arrivals = (await dashboard.takeFrames()).filter(({ live, at }) => live && at > blockedAt && at <= unblockedAt).map(({ at }) => at);
      expect(arrivals.length).toBeGreaterThan(15);
      expect(Math.max(...arrivals.slice(1).map((at, index) => at - arrivals[index]!))).toBeLessThanOrEqual(100);
      await sending;
    } finally {
      await worker.close();
      await dashboard.close();
    }
  }, 60_000);

  test("a crashed worker restarts on the same port and the finished lap stays readable", async () => {
    harness.errors.length = 0;
    const since = await latestSessionId();
    const dashboard = await harness.connectClient();
    const worker = await listenOnWorker();
    let saved: Awaited<ReturnType<typeof savedLapsSince>>;
    try {
      await worker.deliver(slice(game.untilFinishedLap));
      await harness.until(async () => (await savedLapsSince(since)).some(isFinished));
      saved = await savedLapsSince(since);
      const { port } = worker.listener;
      void worker.sender.send(port, framesOf(slice(game.afterFinishedLap)), FRAMES_PER_SECOND);
      await Bun.sleep(1_500);
      await harness.until(async () => (await dashboard.takeFrames()).some(({ live }) => live));
      const crashedAt = Date.now();
      const acceptedBefore = worker.host.counters.acceptedPackets;
      harness.crashWorker();
      await harness.until(async () => (await dashboard.takeFrames()).some(({ live, at }) => live && at > crashedAt + 500));
      expect(harness.errors.join("\n")).toContain("Worker exited unexpectedly");
      await harness.until(() => worker.host.counters.readAtMs > crashedAt && worker.host.counters.acceptedPackets > acceptedBefore);
      expect(worker.listener.port).toBe(port);
      await expect(bindUdp(port)).rejects.toThrow("EADDRINUSE");
    } finally {
      await worker.close();
      await dashboard.close();
    }
    await runSessionCaptureMaintenanceNow();
    expect((await savedLapsSince(since)).slice(0, saved.length)).toEqual(saved);
    const recorded = await harness.recordedSince(since);
    const crashed = recorded.find(({ session }) => session.id === saved.at(-1)!.sessionId)!;
    const resumed = recorded.at(-1)!;
    expect(crashed.packets.length).toBeGreaterThan(300);
    expectDrivenOrder(crashed.packets);
    expect(resumed.session.id).toBeGreaterThan(crashed.session.id);
    expect(resumed.identity.trackId).toBe(crashed.identity.trackId);
    expect(resumed.packets.length).toBeGreaterThan(0);
  }, 90_000);

  test("closing the game closes its session and the next launch starts another", async () => {
    const datagrams = slice(game.untilFinishedLap);
    const expected = await recordOnMain(datagrams, closeGame);
    expect(finishedLaps(expected.recorded).length).toBeGreaterThanOrEqual(1);

    const since = await latestSessionId();
    const worker = await listenOnWorker();
    try {
      await worker.deliver(datagrams);
      await harness.until(async () => (await savedLapsSince(since)).some(isFinished));
      await harness.until(async () => isSessionActive() && isRecordingSession(await latestSessionId()));
      const closing = await latestSessionId();
      await closeGame();
      expect(isRecordingSession(closing)).toBe(false);
      expect(await latestSessionId()).toBe(closing);
      expect(comparable(await harness.recordedSince(since))).toEqual(comparable(expected.recorded));

      setMirroredRunningGame(game.gameId);
      await worker.deliver(slice(game.afterFinishedLap).slice(0, 1_000));
      await harness.until(async () => {
        const next = await latestSessionId();
        return next > closing && isRecordingSession(next);
      });
      expect(isRecordingSession(closing)).toBe(false);
    } finally {
      await worker.close();
    }
  }, 90_000);

  test("unusable datagrams count as they do on the main thread and stop nothing", async () => {
    const telemetry = slice(game.untilFinishedLap);
    const unusable = [Buffer.alloc(1, 1), Buffer.alloc(28, 1), Buffer.alloc(29), Buffer.alloc(200, 0xab), ...game.malformed(telemetry)];
    const datagrams = telemetry.flatMap((datagram, index) => index % 50 === 0 ? [unusable[(index / 50) % unusable.length]!, datagram] : [datagram]);
    const expected = await recordOnMain(datagrams);
    expect(expected.counters.droppedPackets).toBeGreaterThanOrEqual(datagrams.filter(({ length }) => length < 29).length);
    expect(finishedLaps(expected.recorded).length).toBeGreaterThanOrEqual(1);

    const since = await latestSessionId();
    const worker = await listenOnWorker();
    try {
      await worker.deliver(datagrams);
      await harness.until(() => {
        const { acceptedPackets, droppedPackets } = worker.host.counters;
        return acceptedPackets >= expected.counters.acceptedPackets && droppedPackets >= expected.counters.droppedPackets;
      });
      expect(totals(worker.host.counters)).toEqual(expected.counters);
      expect(worker.listener.droppedPackets).toBe(expected.droppedPackets);
    } finally {
      await worker.close();
    }
    expect(comparable(await harness.recordedSince(since))).toEqual(comparable(expected.recorded));
  }, 90_000);
});

describe("Forza pit stops and the telemetry port", () => {
  useRecording(FORZA);

  test("race-off datagrams in the pits snapshot the lap without splitting the session", async () => {
    const expected = await recordOnMain(slice(FORZA_PIT_STOP));
    expect(expected.recorded).toHaveLength(1);
    expect(expected.recorded[0]!.laps.filter(({ lapNumber }) => lapNumber === 1)).toHaveLength(1);
    expect(expected.recorded[0]!.laps.find(({ lapNumber }) => lapNumber === 1)!.lapTime).toBeCloseTo(98.955, 2);

    const since = await latestSessionId();
    const worker = await listenOnWorker();
    try {
      expect(isForzaRaceOffPacket(recording[FORZA_IN_PIT]!)).toBe(true);
      await worker.deliver(slice([FORZA_PIT_STOP[0], FORZA_IN_PIT]));
      await harness.until(async () => (await savedLapsSince(since)).length >= 2);
      expect((await savedLapsSince(since)).map(({ lapNumber }) => lapNumber)).toEqual([0, 1]);
      const inPit = await latestSessionId();
      await harness.until(() => isRecordingSession(inPit));
      expect(isSessionActive()).toBe(true);
      expect(worker.host.counters.forzaRaceActive).toBe(true);

      await worker.deliver(slice([FORZA_IN_PIT, FORZA_PIT_STOP[1]]));
      expect(await latestSessionId()).toBe(inPit);
    } finally {
      await worker.close();
    }
    expect(comparable(await harness.recordedSince(since))).toEqual(comparable(expected.recorded));
  }, 120_000);

  test("changing the port moves the socket and keeps the session", async () => {
    const datagrams = slice(FORZA_STINT);
    const expected = await recordOnMain(datagrams);
    expect(expected.recorded).toHaveLength(1);

    const since = await latestSessionId();
    const worker = await listenOnWorker();
    try {
      await worker.deliver(datagrams.slice(0, 1_000));
      const oldPort = worker.listener.port;
      const newPort = await freeUdpPort();
      expect(newPort).not.toBe(oldPort);
      await worker.listener.restart(newPort);
      expect(worker.listener.port).toBe(newPort);
      await closeUdp(await bindUdp(oldPort));
      await worker.sender.send(oldPort, [datagrams.slice(0, 10)]);
      await worker.deliver(datagrams.slice(1_000));
    } finally {
      await worker.close();
    }
    expect(comparable(await harness.recordedSince(since))).toEqual(comparable(expected.recorded));
  }, 60_000);

  test("a port in use is reported and a later change to a free port works", async () => {
    const datagrams = slice(FORZA_STINT);
    const expected = await recordOnMain(datagrams);
    const occupant = await bindUdp(0);
    const busyPort = occupant.address().port;
    const since = await latestSessionId();
    const worker = launchOnWorker();
    try {
      await expect(worker.listener.start(busyPort, LOOPBACK)).rejects.toThrow("EADDRINUSE");
      await worker.listener.restart(await freeUdpPort());
      await worker.deliver(datagrams);
    } finally {
      await worker.close();
      await closeUdp(occupant);
    }
    expect(comparable(await harness.recordedSince(since))).toEqual(comparable(expected.recorded));
  }, 60_000);
});
