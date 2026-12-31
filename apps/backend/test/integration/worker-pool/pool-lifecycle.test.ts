import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { saveTrackFacts } from "@raceiq/shared/racing/tracks/storage/meta";
import { installWorkerPool, retireWorkerArchives, runWorkerJob, runWorkerJobsInline, runWorkerJobWithBuffers } from "@raceiq/worker-pool/client";
import { defineWorkerJob, WorkerJobError } from "@raceiq/worker-pool/job";
import type { WorkerPool, WorkerPoolOptions } from "@raceiq/worker-pool/pool";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { doubled, echo, exitOnFirstWorkers, hang, nextInvalidation, nextRetirement, testJobs, throwing, uncloneable } from "../../support/worker-pool/test-jobs";

const pools: WorkerPool[] = [];

let clone: string;
const cloneBefore = process.env.RACEIQ_GAME_PACKS_DIR;
beforeAll(() => {
  clone = mkdtempSync(join(tmpdir(), "raceiq-game-packs-"));
  process.env.RACEIQ_GAME_PACKS_DIR = clone;
});
afterAll(() => {
  if (cloneBefore === undefined) delete process.env.RACEIQ_GAME_PACKS_DIR;
  else process.env.RACEIQ_GAME_PACKS_DIR = cloneBefore;
  rmSync(clone, { recursive: true, force: true });
});

afterEach(async () => {
  runWorkerJobsInline(null);
  installWorkerPool(null);
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
});

function install(options: Partial<WorkerPoolOptions> = {}) {
  let created = 0;
  const pool = createBackendWorkerPool({
    size: 2,
    isRecording: () => false,
    createWorker: () => new Worker(new URL("../../support/worker-pool/test-worker.ts", import.meta.url), { workerData: { workerNumber: ++created } }),
    ...options,
  });
  pools.push(pool);
  installWorkerPool(pool);
  return { pool, created: () => created };
}

async function eventually(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Condition was not reached");
    await Bun.sleep(10);
  }
}

test("a job whose worker exits once is retried on a new worker", async () => {
  const { created } = install();
  expect(await runWorkerJob(exitOnFirstWorkers, 1)).toBe(2);
  expect(created()).toBe(2);
});

test("a second worker exit fails only its own request and names the job type", async () => {
  const { created } = install({ size: 1 });
  const failing = runWorkerJob(exitOnFirstWorkers, 2).then(() => null, (error: unknown) => error);
  const other = runWorkerJob(echo, "other");
  const error = await failing;
  expect(error).toBeInstanceOf(WorkerJobError);
  expect(error).toMatchObject({ jobType: "ai-coaching", jobName: "exit-on-first-workers", reason: "worker-failed" });
  expect((error as WorkerJobError).message).toContain("ai-coaching");
  expect(await other).toBe("other");
  expect(created()).toBe(3);
});

test("a job that never finishes times out on both attempts, scaled by its units", async () => {
  const { created } = install({ size: 1, jobTimeoutMs: 50 });
  await expect(runWorkerJob(hang, null, { units: 2 })).rejects.toMatchObject({ jobType: "lap-evidence", reason: "worker-failed", message: expect.stringContaining("timed out after 100 ms") });
  expect(created()).toBe(2);
});

test("thrown errors and results that cannot be cloned fail the job", async () => {
  install({ size: 1 });
  await expect(runWorkerJob(throwing, "broken input")).rejects.toMatchObject({ reason: "worker-failed", message: expect.stringContaining("broken input") });
  await expect(runWorkerJob(uncloneable, null)).rejects.toMatchObject({ jobName: "uncloneable", reason: "worker-failed" });
  expect(await runWorkerJob(echo, "still working")).toBe("still working");
});

test("result buffers move to the caller, and a relay can move the result onward", async () => {
  install();
  const { result, buffers } = await runWorkerJobWithBuffers(doubled, new Uint8Array([1, 2, 3]));
  expect([...result.values]).toEqual([2, 4, 6]);
  expect(buffers).toHaveLength(1);
  expect(buffers[0]).toBe(result.values.buffer);
  const relayed = structuredClone(result, { transfer: buffers });
  expect([...relayed.values]).toEqual([2, 4, 6]);
  expect(result.values.byteLength).toBe(0);
});

test("a busy worker handles lap invalidation and archive retirement", async () => {
  const { pool } = install();
  const invalidated = runWorkerJob(nextInvalidation, null);
  const retired = runWorkerJob(nextRetirement, null);
  expect(pool.workerCount()).toBe(2);
  cacheDelete(987_654);
  retireWorkerArchives();
  expect(await invalidated).toBe(987_654);
  expect(await retired).toBe("retired");
});

test("a track segment edit replaces the worker before the next lap job", async () => {
  const slug = "worker-pool-segments-test";
  const { created } = install({ size: 1 });
  try {
    expect(await runWorkerJob(echo, "before")).toBe("before");
    saveTrackFacts(slug, { slug, track: slug, layout: "test", layoutName: "Test", name: "Test", corners: [{ number: 1, name: "One" }] });
    expect(await runWorkerJob(echo, "after")).toBe("after");
    expect(created()).toBe(2);
  } finally {
    rmSync(join(SHARED_DIR, "tracks", "meta", `${slug}.json`), { force: true });
  }
});

test("workers start on demand, stop when idle, and start again", async () => {
  const { pool } = install({ idleShutdownMs: 50 });
  expect(pool.workerCount()).toBe(0);
  expect(await runWorkerJob(echo, "first")).toBe("first");
  await eventually(() => pool.workerCount() === 0);
  expect(await runWorkerJob(echo, "second")).toBe("second");
});

test("closing during running and queued jobs leaves no worker", async () => {
  const { pool } = install({ size: 1 });
  const outcomes = Promise.allSettled([runWorkerJob(hang, null), runWorkerJob(echo, "queued")]);
  await pool.close();
  for (const outcome of await outcomes) expect(outcome).toMatchObject({ status: "rejected", reason: { reason: "pool-closed" } });
  expect(pool.workerCount()).toBe(0);
});

test("the backend worker entry starts and reports jobs it does not know", async () => {
  const pool = createBackendWorkerPool({ size: 1, isRecording: () => false });
  pools.push(pool);
  await expect(pool.run(defineWorkerJob("missing-job", "line-spread"), null)).rejects.toMatchObject({ reason: "worker-failed", message: expect.stringContaining("Unknown worker job missing-job") });
  expect(pool.workerCount()).toBe(1);
}, 30_000);

test("inline jobs run on the calling thread until the pool is restored", async () => {
  const { pool } = install();
  runWorkerJobsInline(testJobs);
  expect(await runWorkerJob(echo, "inline")).toBe("inline");
  expect(pool.workerCount()).toBe(0);
  runWorkerJobsInline(null);
  expect(await runWorkerJob(echo, "pooled")).toBe("pooled");
  expect(pool.workerCount()).toBe(1);
});

test("a job without an installed pool is rejected", async () => {
  await expect(runWorkerJob(echo, "nowhere")).rejects.toMatchObject({ jobType: "line-spread", reason: "pool-closed" });
});
