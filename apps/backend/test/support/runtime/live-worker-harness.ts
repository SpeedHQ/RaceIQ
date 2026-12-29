import { spyOn } from "bun:test";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { and, asc, eq, gt, isNotNull } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import type { GameId } from "@raceiq/shared/games/ids";
import { iterateSessionTelemetry } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { initServerGameAdapters } from "../../../src/games/init";
import { LiveWorkerHost } from "../../../src/live-worker/host";
import app from "../../../src/routes/index";
import { createHttpAccess } from "../../../src/runtime/http-access";
import { startHttpServer } from "../../../src/runtime/http-server";
import { REPLAY_CHANNEL } from "./live-worker-channel";

/** More than can be on their way to the client when the main thread stops. */
export const FRAMES_WHILE_BLOCKED = 20;

/** A main HTTP server, the worker replaying into it, and everything logged as an error. */
export async function startLiveWorkerHarness(gameId: GameId) {
  initServerGameAdapters();
  registerDriverProfileLapNotifier(() => {});
  const server = startHttpServer({ app, port: 0, staticDir: null, devPublicDir: null, access: await createHttpAccess({ NODE_ENV: "production" }) });
  const channel = new BroadcastChannel(REPLAY_CHANNEL);
  const errors: string[] = [];
  const errorLog = spyOn(console, "error").mockImplementation((...args) => { errors.push(args.join(" ")); });
  const hosts: LiveWorkerHost[] = [];
  return {
    errors,
    /** Runs a replay entry from this folder. `plan` reaches it through `workerData.plan`. */
    createHost(entry: URL, plan: unknown): LiveWorkerHost {
      const host = new LiveWorkerHost({
        mainHttpPort: server.port!,
        createWorker: (data) => new Worker(entry, { workerData: { ...data, plan } }),
      });
      hosts.push(host);
      return host;
    },
    /** Keeps a failed test's worker from recording into the next test. */
    async stopHosts(): Promise<void> {
      await Promise.all(hosts.splice(0).map((host) => host.shutDown()));
    },
    /** Resolves when the entry announces that its recording has been read to the end. */
    replayEnds(): Promise<void> {
      const { promise, resolve } = Promise.withResolvers<void>();
      channel.onmessage = ({ data }) => { if (data === "exhausted") resolve(); };
      return promise;
    },
    crashWorker: () => channel.postMessage("crash"),
    /** Stops the worker thread for `WORKER_BLOCK_MS`. */
    blockWorker: () => channel.postMessage("block"),
    requestRacingLine: (trackId: string, carId: string) => channel.postMessage({ racingLine: { gameId, trackId, carId } }),
    connectClient: () => connectClient(server.port!),
    recordedSince: (sessionId: number) => recordedSince(gameId, sessionId),
    hasReadableLapSince: (sessionId: number) => hasReadableLapSince(gameId, sessionId),
    async until(condition: () => boolean | Promise<boolean>): Promise<void> {
      const deadline = Date.now() + 20_000;
      while (!(await condition())) {
        if (Date.now() > deadline) throw new Error(`Condition not met; errors: ${errors.join("\n")}`);
        await Bun.sleep(5);
      }
    },
    close(): void {
      errorLog.mockRestore();
      channel.close();
      void server.stop(true);
    },
  };
}

export async function latestSessionId(): Promise<number> {
  return Math.max(0, ...(await db.select({ id: sessions.id }).from(sessions).all()).map(({ id }) => id));
}

/** A crash keeps only laps whose recording is published, which happens some time after the lap row is saved. */
async function hasReadableLapSince(gameId: GameId, sessionId: number): Promise<boolean> {
  const readable = await db.select({ id: laps.id }).from(laps).innerJoin(sessions, eq(sessions.id, laps.sessionId))
    .where(and(eq(sessions.gameId, gameId), gt(laps.sessionId, sessionId), gt(laps.lapTime, 0), isNotNull(laps.captureChunkId))).limit(1).all();
  return readable.length > 0;
}

async function recordedSince(gameId: GameId, sessionId: number) {
  const rows = await db.select().from(sessions).where(and(eq(sessions.gameId, gameId), gt(sessions.id, sessionId))).orderBy(asc(sessions.id)).all();
  return Promise.all(rows.map(async (session) => ({
    session,
    identity: { carId: session.carId, trackId: session.trackId, sessionType: session.sessionType },
    laps: (await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(asc(laps.id)).all()).map((lap) => ({
      lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, invalidReason: lap.invalidReason,
      sectorTimes: lap.sectorTimes, nativeSectorTimes: lap.nativeSectorTimes, classification: lap.classification, rawFrameCount: lap.rawFrameCount,
    })),
    packets: await recordedPackets(session.id, gameId),
  })));
}

/** Reads one packet at a time: a decoded LMU packet takes about 1 MB, and a CI runner has 8 GB for every test it runs. */
async function recordedPackets(sessionId: number, gameId: GameId): Promise<number[][]> {
  const packets: number[][] = [];
  for await (const packet of iterateSessionTelemetry(sessionId, gameId)) {
    packets.push([packet.LapNumber, packet.CurrentLap, packet.Speed, packet.PositionX, packet.PositionZ]);
  }
  return packets;
}

interface ReceivedFrame {
  at: number;
  live: boolean;
  streamId: string;
  sequence: number;
  liveIssues: boolean;
}

async function connectClient(port: number) {
  const newFrames = new Int32Array(new SharedArrayBuffer(4));
  const thread = new Worker(new URL("./live-worker-client.ts", import.meta.url), { workerData: { port, newFrames } });
  const failures: { sessionId: number; error: string }[] = [];
  thread.on("message", (message) => { if (message.type === "recording-failed") failures.push(message); });
  await once(thread, "message");
  const takeFrames = async (): Promise<ReceivedFrame[]> => {
    const { promise, resolve } = Promise.withResolvers<ReceivedFrame[]>();
    const listener = (message: { type: string; frames: ReceivedFrame[] }) => {
      if (message.type !== "frames") return;
      thread.off("message", listener);
      resolve(message.frames);
    };
    thread.on("message", listener);
    thread.postMessage("take");
    return promise;
  };
  return {
    failures,
    takeFrames,
    /** Blocks this thread until the client has `count` new live frames, or 10 seconds pass; returns the frames that arrived. */
    newLiveFramesWhileBlocked(count: number): number {
      const before = Atomics.load(newFrames, 0);
      return blockThisThreadUntil(newFrames, before + count, 10_000) - before;
    },
    close: () => thread.terminate(),
  };
}

/** Blocks this thread until other threads have raised `counter` to `target`; returns the count reached. */
export function blockThisThreadUntil(counter: Int32Array, target: number, timeoutMs: number): number {
  const deadline = performance.now() + timeoutMs;
  let count = Atomics.load(counter, 0);
  while (count < target && performance.now() < deadline) {
    Atomics.wait(counter, 0, count, deadline - performance.now());
    count = Atomics.load(counter, 0);
  }
  return count;
}
