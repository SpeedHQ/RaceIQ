import { afterEach, expect, spyOn, test } from "bun:test";
import { renameSync, rmSync } from "node:fs";
import { eq, inArray } from "drizzle-orm";
import { deleteLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { saveCorners } from "@raceiq/backend-core/db/track-queries";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { db } from "@raceiq/db";
import { createExperiment } from "@raceiq/db/experiment-queries";
import { experiments, laps, sessions } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { createSessionAnalyseRoutes } from "@raceiq/session-analyse/server";
import { computeReviewLineSpread } from "@raceiq/session-analyse/server/line-spread";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import type { WorkerPool } from "@raceiq/worker-pool/pool";
import { computeCleanLapAggregate, selectEvidenceLaps } from "../../../src/experiments/lap-evidence/aggregate";
import { loadCleanLapAggregate } from "../../../src/experiments/lap-evidence/load";
import { initServerGameAdapters } from "../../../src/games/init";
import { resolveLapCorners } from "../../../src/tracks/corner-resolution";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { runReviewLineSpread } from "../../../src/worker-pool/jobs/line-spread-runner";
import { recordFmSession } from "../../support/driver-profile/fm-recording";

initGameAdapters();
initServerGameAdapters();

const TIMEOUT_MS = 60_000;
const SHORT_LAP = 2;
const SHORT_LAP_FRAMES = 10;
const UNDECODABLE_LAP = 4;
const PAST_END_OF_FILE = 1_000_000_000;

const recordings: { sessionId: number; lapIds: number[]; rawFile: string }[] = [];
const experimentIds: number[] = [];
const pools: WorkerPool[] = [];

afterEach(async () => {
  installWorkerPool(null);
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
  for (const { sessionId, lapIds, rawFile } of recordings.splice(0)) {
    clearCache(lapIds);
    await deleteSession(sessionId);
    rmSync(rawFile, { force: true });
  }
  for (const id of experimentIds.splice(0)) await db.delete(experiments).where(eq(experiments.id, id)).run();
});

function clearCache(lapIds: readonly number[]): void {
  for (const id of lapIds) cacheDelete(id);
}

function installPool(): WorkerPool {
  const pool = createBackendWorkerPool({ size: 1, isRecording: () => false });
  pools.push(pool);
  installWorkerPool(pool);
  return pool;
}

async function recordLaps() {
  const recording = await recordFmSession([
    { frames: 90, coastFrames: 60 },
    { frames: 120, coastFrames: 30 },
    { frames: SHORT_LAP_FRAMES, coastFrames: 0 },
    { frames: 150, coastFrames: 100 },
    { frames: 90, coastFrames: 30 },
  ]);
  recordings.push(recording);
  await db.update(laps).set({ rawByteOffset: PAST_END_OF_FILE }).where(eq(laps.id, recording.lapIds[UNDECODABLE_LAP]!)).run();
  return { ...recording, decodable: recording.lapIds.filter((_, index) => index !== UNDECODABLE_LAP) };
}

async function experimentWith(lapIds: number[]): Promise<number> {
  const id = await createExperiment({ gameId: "fm-2023", name: "lap-analysis-jobs" });
  experimentIds.push(id);
  await db.update(laps).set({ experimentId: id }).where(inArray(laps.id, lapIds)).run();
  return id;
}

const lineSpreadUrl = (sessionId: number, lapIds: readonly number[]) =>
  `/api/laps/review-line-spread?gameId=fm-2023&sessionId=${sessionId}&lapIds=${lapIds.join(",")}`;

test("line spread matches the direct computation and is reused until a lap or corner changes", async () => {
  const { sessionId, lapIds, decodable } = await recordLaps();
  const routes = createSessionAnalyseRoutes(runReviewLineSpread);
  const direct = async (ids: number[]) => {
    const { trace } = await computeReviewLineSpread({ lapIds: ids }, resolveLapCorners);
    return JSON.parse(JSON.stringify(trace)) as typeof trace;
  };
  const requested = async (ids: number[]) => {
    const response = await routes.request(lineSpreadUrl(sessionId, ids));
    expect(response.status).toBe(200);
    return response.json();
  };

  const expectedAll = await direct(lapIds);
  expect(expectedAll.lapCount).toBe(3);
  expect(expectedAll.fracs.length).toBeGreaterThan(0);
  clearCache(lapIds);
  const coldPool = installPool();
  expect(await requested(lapIds)).toEqual(expectedAll);
  expect(coldPool.workerCount()).toBe(1);

  const undecodableLapPool = installPool();
  expect(await requested(lapIds)).toEqual(expectedAll);
  expect(undecodableLapPool.workerCount()).toBe(1);

  const expectedDecodable = await direct(decodable);
  expect(await requested(decodable)).toEqual(expectedDecodable);
  const reusedPool = installPool();
  expect(await requested(decodable)).toEqual(expectedDecodable);
  expect(reusedPool.workerCount()).toBe(0);

  cacheDelete(decodable[0]!);
  expect(await requested(decodable)).toEqual(expectedDecodable);
  expect(reusedPool.workerCount()).toBe(1);

  const afterCornerEditPool = installPool();
  await saveCorners("result-cache-test", [], "fm-2023");
  expect(await requested(decodable)).toEqual(expectedDecodable);
  expect(afterCornerEditPool.workerCount()).toBe(1);
}, TIMEOUT_MS);

test("line spread follows changes that send no invalidation to the main thread", async () => {
  const { sessionId, decodable, rawFile } = await recordLaps();
  const routes = createSessionAnalyseRoutes(runReviewLineSpread);
  installPool();
  const requested = async () => (await routes.request(lineSpreadUrl(sessionId, decodable))).json();
  const direct = async () => JSON.parse(JSON.stringify((await computeReviewLineSpread({ lapIds: decodable }, resolveLapCorners)).trace)) as unknown;
  const original = await requested();
  expect(original).toEqual(await direct());

  await db.update(laps).set({ rawFrameCount: SHORT_LAP_FRAMES }).where(eq(laps.id, decodable[0]!)).run();
  const shortened = await requested();
  expect(shortened).not.toEqual(original);
  expect(shortened).toEqual(await direct());

  await db.update(sessions).set({ trackId: "3" }).where(eq(sessions.id, sessionId)).run();
  expect(await requested()).toEqual(await direct());
  await db.update(sessions).set({ trackId: "2" }).where(eq(sessions.id, sessionId)).run();

  renameSync(rawFile, `${rawFile}.away`);
  expect(await requested()).toMatchObject({ lapCount: 0 });
  renameSync(`${rawFile}.away`, rawFile);
  expect(await requested()).toEqual(shortened);
}, TIMEOUT_MS);

test("lap evidence matches the direct computation and is reused until its laps change", async () => {
  const { lapIds, decodable } = await recordLaps();
  const experimentId = await experimentWith(lapIds);
  const direct = async () => computeCleanLapAggregate(await selectEvidenceLaps(experimentId));

  const expected = await direct();
  expect(expected).toMatchObject({ ok: true, fallbackSingleLap: false, consistency: { cleanLapCount: 3 } });
  expect(expected.lapIds).toEqual(decodable.filter((id) => id !== lapIds[SHORT_LAP]));
  expect(expected.lapBreakdown).toHaveLength(lapIds.length);
  clearCache(lapIds);
  const coldPool = installPool();
  expect(await loadCleanLapAggregate(experimentId)).toEqual(expected);
  expect(coldPool.workerCount()).toBe(1);

  const undecodableLapPool = installPool();
  expect(await loadCleanLapAggregate(experimentId)).toEqual(expected);
  expect(undecodableLapPool.workerCount()).toBe(1);

  await db.update(laps).set({ experimentId: null }).where(eq(laps.id, lapIds[UNDECODABLE_LAP]!)).run();
  const expectedDecodable = await direct();
  expect(await loadCleanLapAggregate(experimentId)).toEqual(expectedDecodable);
  const reusedPool = installPool();
  expect(await loadCleanLapAggregate(experimentId)).toEqual(expectedDecodable);
  expect(reusedPool.workerCount()).toBe(0);
}, TIMEOUT_MS);

test("a lap changed while its job runs is not cached", async () => {
  const { sessionId, decodable } = await recordLaps();
  const routes = createSessionAnalyseRoutes(runReviewLineSpread);
  installPool();
  const running = routes.request(lineSpreadUrl(sessionId, decodable));
  await Bun.sleep(100);
  cacheDelete(decodable[0]!);
  expect((await running).status).toBe(200);
  const nextPool = installPool();
  expect((await routes.request(lineSpreadUrl(sessionId, decodable))).status).toBe(200);
  expect(nextPool.workerCount()).toBe(1);
}, TIMEOUT_MS);

test("lap evidence falls back to one representative lap on the pool", async () => {
  const { lapIds } = await recordLaps();
  const [good] = lapIds;
  const experimentId = await experimentWith([good!, lapIds[SHORT_LAP]!, lapIds[UNDECODABLE_LAP]!]);
  const expected = await computeCleanLapAggregate(await selectEvidenceLaps(experimentId));
  expect(expected).toMatchObject({ ok: true, fallbackSingleLap: true, lapIds: [good!] });
  clearCache(lapIds);
  const pool = installPool();
  expect(await loadCleanLapAggregate(experimentId)).toEqual(expected);
  expect(pool.workerCount()).toBe(1);
}, TIMEOUT_MS);

test("a lap deleted after validation gives the line spread's 400 response", async () => {
  const { sessionId, decodable } = await recordLaps();
  installPool();
  const routes = createSessionAnalyseRoutes(async (input, signal) => {
    await deleteLap(decodable[0]!);
    return runReviewLineSpread(input, signal);
  });
  const response = await routes.request(lineSpreadUrl(sessionId, decodable));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Selected laps must belong to session." });
}, TIMEOUT_MS);

test("an aborted line spread request is not a server error and leaves the pool usable", async () => {
  const { sessionId, decodable } = await recordLaps();
  installPool();
  const controller = new AbortController();
  const aborting = createSessionAnalyseRoutes((input, signal) => {
    const result = runReviewLineSpread(input, signal);
    controller.abort();
    return result;
  });
  const errors = spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await aborting.request(lineSpreadUrl(sessionId, decodable), { signal: controller.signal });
    expect(response.status).toBe(408);
    expect(errors).not.toHaveBeenCalled();
  } finally {
    errors.mockRestore();
  }
  const later = await createSessionAnalyseRoutes(runReviewLineSpread).request(lineSpreadUrl(sessionId, decodable));
  expect(later.status).toBe(200);
}, TIMEOUT_MS);
