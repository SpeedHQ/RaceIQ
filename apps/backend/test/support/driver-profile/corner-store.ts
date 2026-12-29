import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Worker } from "node:worker_threads";
import { eq } from "drizzle-orm";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { saveCorners } from "@raceiq/backend-core/db/track-queries";
import { isSessionActive, registerActiveSessionQuery } from "@raceiq/backend-core/session-capture/session-activity";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { resolveDataDir } from "@raceiq/runtime-config/data-dir";
import type { DriverCornerBuildStatus } from "@raceiq/shared/racing/driver-profile/corners";
import { installWorkerPool, runWorkerJob } from "@raceiq/worker-pool/client";
import type { WorkerPool } from "@raceiq/worker-pool/pool";
import { createDriverCorners, installDriverCorners } from "../../../src/driver-profile/corners/service";
import { cornerSessionJob, type CornerSessionRequest } from "../../../src/driver-profile/corners/session-job";
import { driverRoutes } from "../../../src/routes/driver-routes";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { recordFmSession, type RecordedFmLap } from "./fm-recording";

export const GAME = "fm-2023";
/** No curated segments exist for this id, so only corners saved by a test apply. */
export const CORNER_TRACK = "990118";
export const DAY_MS = 86_400_000;

const APPROACH_FRAMES = 10;
const TURN_LENGTH_M = 100;

/** Three 100 m turns with 100 m between them. */
export const TURNS = [
  { index: 0, label: "T1", distanceStart: 100, distanceEnd: 200 },
  { index: 1, label: "T2", distanceStart: 300, distanceEnd: 400 },
  { index: 2, label: "T3", distanceStart: 500, distanceEnd: 600 },
];

/** Pedals follow the frame inside the turn; one frame lasts 1/30 s. */
interface DrivenTurn {
  frames: number;
  speed?: number;
  /** Frames with the brake pressed, from the start of the turn. */
  brakeFrames?: number;
  /** First frame with part throttle; 0 is on throttle all the way. */
  throttleFrom?: number;
  /** First frame with full throttle; never by default. */
  fullThrottleFrom?: number;
}

/** A lap at 50 m/s between turns. `steerStep` flips the wheel by twice that much every 0.1 s. */
export function drivenLap(turns: readonly DrivenTurn[], steerStep = 0): RecordedFmLap {
  const frames: ReturnType<NonNullable<RecordedFmLap["frame"]>>[] = [];
  const straight = (from: number) => {
    for (let i = 0; i < APPROACH_FRAMES; i++) frames.push({ speed: 50, distance: from + (i * TURN_LENGTH_M) / APPROACH_FRAMES, throttle: 255 });
  };
  straight(0);
  for (const [position, turn] of turns.entries()) {
    const { frames: count, speed = 20, brakeFrames = 0, throttleFrom = 0, fullThrottleFrom = Infinity } = turn;
    const start = TURNS[position]!.distanceStart;
    for (let i = 0; i < count; i++) {
      const onThrottle = i >= fullThrottleFrom ? 255 : 150;
      frames.push({ speed, distance: start + (i * TURN_LENGTH_M) / count, brake: i < brakeFrames ? 200 : 0, throttle: i < throttleFrom ? 0 : onThrottle });
    }
    straight(start + TURN_LENGTH_M);
  }
  return {
    frames: frames.length,
    coastFrames: 0,
    frame: (index) => ({ ...frames[index], steer: Math.floor(index / 3) % 2 === 0 ? steerStep : -steerStep }),
  };
}

/** One lap through the first turn, with its lowest speed as the only difference. */
export const simpleLap = (speed = 20): RecordedFmLap => drivenLap([{ frames: 20, speed }]);

export function useCornerStore() {
  const recorded: { sessionId: number; rawFile: string }[] = [];
  let pool: WorkerPool | null = null;
  let corners: ReturnType<typeof createDriverCorners> | null = null;

  return {
    async reset(): Promise<void> {
      for (const { id } of await db.select({ id: sessions.id }).from(sessions).where(eq(sessions.gameId, GAME)).all()) await deleteSession(id);
      await saveCorners(CORNER_TRACK, TURNS, GAME, false);
    },

    /** The real pool, DuckDB worker and store. `afterJob` runs once a session batch is decoded. */
    install({ createWorker, afterJob = () => {} }: { createWorker?: () => Worker; afterJob?: () => void | Promise<void> } = {}) {
      pool ??= createBackendWorkerPool({ size: 2, isRecording: isSessionActive });
      installWorkerPool(pool);
      const jobs: CornerSessionRequest[] = [];
      corners = createDriverCorners({
        createWorker,
        async runSession(request, signal) {
          jobs.push(request);
          const frames = await runWorkerJob(cornerSessionJob, request, { signal });
          await afterJob();
          return frames;
        },
      });
      installDriverCorners(corners);
      return { corners, jobs };
    },

    async record(driven: readonly RecordedFmLap[], createdAt: Date, trackId = CORNER_TRACK) {
      const session = await recordFmSession(driven, trackId);
      recorded.push(session);
      await db.update(laps).set({ createdAt: createdAt.toISOString() }).where(eq(laps.sessionId, session.sessionId)).run();
      return session;
    },

    async cleanUp(): Promise<void> {
      registerActiveSessionQuery(() => false);
      await corners?.stop();
      installDriverCorners(null);
      installWorkerPool(null);
      await pool?.close();
      corners = null;
      pool = null;
      for (const { sessionId, rawFile } of recorded.splice(0)) {
        await deleteSession(sessionId);
        rmSync(rawFile, { force: true });
      }
      await saveCorners(CORNER_TRACK, [], GAME, false);
      deleteStore();
    },
  };
}

const analyticsFolder = () => join(resolveDataDir(), "analytics");
export const deleteStore = () => rmSync(analyticsFolder(), { recursive: true, force: true });

/** Files in the store as paths below `analytics`, with forward slashes. */
export function storeFiles(): string[] {
  if (!existsSync(analyticsFolder())) return [];
  return readdirSync(analyticsFolder(), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
}

export const cornerRequest = (path: string, init: RequestInit = {}, gameId: string | null = GAME) =>
  driverRoutes.request(`/api/drivers/profile/corners${path}`, { ...init, headers: { ...(gameId ? { "X-Game-Id": gameId } : {}), "Content-Type": "application/json" } });

export const startBuild = (mode = "missing", gameId: string | null = GAME) => cornerRequest("/build", { method: "POST", body: JSON.stringify({ mode }) }, gameId);

export async function buildStatus(): Promise<DriverCornerBuildStatus> {
  const response = await cornerRequest("/build");
  if (response.status !== 200) throw new Error(`Build status answered ${response.status}`);
  return await response.json() as DriverCornerBuildStatus;
}

/** Presses the button and waits until the build stops. */
export async function build(mode = "missing"): Promise<DriverCornerBuildStatus> {
  const response = await startBuild(mode);
  if (response.status !== 202) throw new Error(`Build start answered ${response.status}`);
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const status = await buildStatus();
    if (status.state !== "building") return status;
    await Bun.sleep(20);
  }
  throw new Error("The build did not stop");
}
