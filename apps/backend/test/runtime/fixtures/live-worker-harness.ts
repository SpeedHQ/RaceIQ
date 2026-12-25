import { spyOn } from "bun:test";
import { once } from "node:events";
import { Worker } from "node:worker_threads";
import { and, asc, eq, gt } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import type { GameId } from "@raceiq/shared/games/ids";
import { getSessionTelemetry } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { initServerGameAdapters } from "../../../src/games/init";
import { LiveWorkerHost } from "../../../src/live-worker/host";
import app from "../../../src/routes/index";
import { createHttpAccess } from "../../../src/runtime/http-access";
import { startHttpServer } from "../../../src/runtime/http-server";
import { REPLAY_CHANNEL } from "./live-worker-channel";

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
    createHost(entry: string, plan: unknown): LiveWorkerHost {
      const host = new LiveWorkerHost({
        mainHttpPort: server.port!,
        createWorker: (data) => new Worker(new URL(entry, import.meta.url), { workerData: { ...data, plan } }),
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
    requestRacingLine: (trackId: string, carId: string) => channel.postMessage({ racingLine: { gameId, trackId, carId } }),
    connectClient: () => connectClient(server.port!),
    recordedSince: (sessionId: number) => recordedSince(gameId, sessionId),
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

async function recordedSince(gameId: GameId, sessionId: number) {
  const rows = await db.select().from(sessions).where(and(eq(sessions.gameId, gameId), gt(sessions.id, sessionId))).orderBy(asc(sessions.id)).all();
  return Promise.all(rows.map(async (session) => ({
    session,
    identity: { carId: session.carId, trackId: session.trackId, sessionType: session.sessionType },
    laps: (await db.select().from(laps).where(eq(laps.sessionId, session.id)).orderBy(asc(laps.id)).all()).map((lap) => ({
      lapNumber: lap.lapNumber, lapTime: lap.lapTime, isValid: lap.isValid, invalidReason: lap.invalidReason,
      sectorTimes: lap.sectorTimes, nativeSectorTimes: lap.nativeSectorTimes, classification: lap.classification, rawFrameCount: lap.rawFrameCount,
    })),
    packets: (await getSessionTelemetry(session.id, gameId)).map((packet) => [packet.LapNumber, packet.CurrentLap, packet.Speed, packet.PositionX, packet.PositionZ]),
  })));
}

interface ReceivedFrame {
  at: number;
  live: boolean;
  liveIssues: boolean;
}

async function connectClient(port: number) {
  const thread = new Worker(new URL("./live-worker-client.ts", import.meta.url), { workerData: { port } });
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

export function blockThisThread(durationMs: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, durationMs);
}
