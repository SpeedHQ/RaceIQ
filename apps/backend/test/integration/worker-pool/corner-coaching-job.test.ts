import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { RequestContext } from "@mastra/core/request-context";
import { eq } from "drizzle-orm";
import { CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { getCornerCoachingTool } from "@raceiq/assistant/mastra/tools/corner-coaching";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { deleteLapOnly } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { installWorkerPool, runWorkerJob, runWorkerJobsInline } from "@raceiq/worker-pool/client";
import type { WorkerPool, WorkerPoolOptions } from "@raceiq/worker-pool/pool";
import { bindCornerCoaching, cornerCoachingInput } from "../../../src/ai/corner-coaching";
import { analyzeCornerCoaching, cornerCoachingJob } from "../../../src/ai/corner-coaching-analysis";
import { cornerCoaching, type CornerCoachingAnalysis } from "../../../src/ai/corner-coaching-job";
import { initServerGameAdapters } from "../../../src/games/init";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { recordFmSession, type RecordedFmLap } from "../../support/driver-profile/fm-recording";

initGameAdapters();
initServerGameAdapters();

const GAME_ID = "fm-2023";
const ROAD_ATLANTA = "16";
/** Frame counts that match the 90, 91, 92 and 93 second lap times the recording helper stores. */
const FULL_LAPS: readonly RecordedFmLap[] = [2700, 2730, 2760, 2790].map((frames) => ({ frames, coastFrames: 0 }));

const pools: WorkerPool[] = [];
const sessions: { sessionId: number; rawFile: string }[] = [];

afterEach(async () => {
  runWorkerJobsInline(null);
  installWorkerPool(null);
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
  for (const { sessionId, rawFile } of sessions.splice(0)) {
    await deleteSession(sessionId);
    rmSync(rawFile, { force: true });
  }
});

function install(options: Partial<WorkerPoolOptions> = {}): void {
  const pool = createBackendWorkerPool({ size: 1, isRecording: () => false, ...options });
  pools.push(pool);
  installWorkerPool(pool);
}

async function record(recorded: readonly RecordedFmLap[]): Promise<number[]> {
  const session = await recordFmSession(recorded, ROAD_ATLANTA);
  sessions.push(session);
  return session.lapIds;
}

const sessionRoster = () => getSessionLaps(GAME_ID, sessions.at(-1)!.sessionId);

async function markInvalidPace(id: number): Promise<void> {
  await db.update(laps).set({ isValid: false, classification: "pace" }).where(eq(laps.id, id)).run();
}

async function analyzeBothWays(targetId: number, roster: readonly LapMeta[]): Promise<CornerCoachingAnalysis> {
  const input = cornerCoachingInput(targetId, roster);
  const fromWorker = await runWorkerJob(cornerCoaching, input);
  expect(fromWorker).toEqual(await analyzeCornerCoaching(input));
  return fromWorker;
}

function availableCorners(analysis: CornerCoachingAnalysis) {
  if (!analysis.available) throw new Error(analysis.reason);
  expect(analysis.references.brake.length).toBeGreaterThan(0);
  expect(analysis.references.line).toHaveLength(analysis.references.brake.length);
  return analysis.references.brake;
}

function coachingContext(lapIds: number[], roster: readonly LapMeta[]) {
  const context = bindLapScope(new RequestContext(), lapIds, GAME_ID);
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: "Where should I brake later?" }]);
  bindCornerCoaching(context, { branchLaps: roster });
  return (lapId: number) => getCornerCoachingTool.execute!({ lapId, kinds: ["brake", "line"] }, { requestContext: context });
}

test("a worker finds the same quicker references as the calling thread", async () => {
  install();
  const lapIds = await record(FULL_LAPS);
  const corners = availableCorners(await analyzeBothWays(lapIds[3]!, await sessionRoster()));
  for (const corner of corners) {
    expect(corner).toMatchObject({ status: "quicker", timedLaps: 3, quickerLaps: 3, practiceComparison: false, reference: { lapId: lapIds[0] } });
  }
});

test("invalid laps are searched only while a corner has no valid reference", async () => {
  install();
  const lapIds = await record(FULL_LAPS);
  await markInvalidPace(lapIds[0]!);
  const withValid = availableCorners(await analyzeBothWays(lapIds[3]!, await sessionRoster()));
  for (const corner of withValid) expect(corner).toMatchObject({ timedLaps: 2, practiceComparison: false, reference: { lapId: lapIds[1] } });

  await markInvalidPace(lapIds[1]!);
  await markInvalidPace(lapIds[2]!);
  const onlyInvalid = availableCorners(await analyzeBothWays(lapIds[3]!, await sessionRoster()));
  for (const corner of onlyInvalid) expect(corner).toMatchObject({ timedLaps: 3, practiceComparison: true, reference: { lapId: lapIds[0] } });
});

test("short, undecodable and deleted laps are skipped, and a short target is unavailable", async () => {
  install();
  const [undecodable, deleted, usable, target, short] = await record([...FULL_LAPS, { frames: 1, coastFrames: 0 }]);
  await db.update(laps).set({ rawByteOffset: 999_999_999 }).where(eq(laps.id, undecodable!)).run();
  const roster = await sessionRoster();
  await deleteLapOnly(deleted!);
  const corners = availableCorners(await analyzeBothWays(target!, roster));
  for (const corner of corners) expect(corner).toMatchObject({ timedLaps: 1, reference: { lapId: usable } });
  for (const id of [short!, deleted!]) {
    expect(await analyzeBothWays(id, roster)).toEqual({ available: false, reason: "Target telemetry unavailable." });
  }
});

test("a rejected job is retried on the next call", async () => {
  const lapIds = await record(FULL_LAPS);
  const read = coachingContext(lapIds, await sessionRoster());
  install({ createWorker: () => new Worker(new URL("../../support/worker-pool/test-worker.ts", import.meta.url)) });
  await expect(read(lapIds[3]!)).rejects.toMatchObject({ jobName: "corner-coaching", reason: "worker-failed" });
  install();
  expect(await read(lapIds[3]!)).toMatchObject([{ available: true, targetLap: 4, kind: "brake" }, { available: true, targetLap: 4, kind: "line" }]);
});

test("concurrent calls in one chat share one job", async () => {
  const lapIds = await record(FULL_LAPS);
  let runs = 0;
  runWorkerJobsInline([{ ...cornerCoachingJob, run: (input) => { runs++; return cornerCoachingJob.run(input as Parameters<typeof cornerCoachingJob.run>[0]); } }]);
  const read = coachingContext(lapIds, await sessionRoster());
  const [first, second] = await Promise.all([read(lapIds[3]!), read(lapIds[3]!)]);
  expect(first).toEqual(second);
  expect(runs).toBe(1);
});
