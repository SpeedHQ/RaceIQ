import { afterEach, expect, test } from "bun:test";
import { WORKER_JOB_TYPES, workerPoolSize, type WorkerJobType } from "../../config";
import { defineWorkerJob } from "../../job";
import { createWorkerPool, type WorkerPool, type WorkerPoolOptions } from "../../pool";
import { eventually, FakeFleet, settled } from "../support/fake-workers";

const pools: WorkerPool[] = [];

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
});

function setup(options: Partial<WorkerPoolOptions> = {}) {
  const fleet = new FakeFleet();
  const invalidationListeners = new Set<(lapId: number) => void>();
  const pool = createWorkerPool({
    size: 4,
    now: () => 0,
    isRecording: () => false,
    segmentsRevision: () => 0,
    subscribeLapInvalidation(listener) {
      invalidationListeners.add(listener);
      return () => { invalidationListeners.delete(listener); };
    },
    createWorker: fleet.createWorker,
    ...options,
  });
  pools.push(pool);
  const submit = (type: WorkerJobType, label: string, signal?: AbortSignal) => {
    const outcome = pool.run(defineWorkerJob<string, string>("test-job", type), label, { signal }).then(({ result }) => result);
    // Jobs still running when a test ends are rejected by its cleanup.
    outcome.catch(() => {});
    return outcome;
  };
  const invalidate = (lapId: number) => { for (const listener of invalidationListeners) listener(lapId); };
  return { fleet, pool, submit, invalidate, invalidationListeners };
}

const TYPE_BY_LETTER: Record<string, WorkerJobType> = {
  s: "scene-asset", a: "lap-replay", l: "line-spread", c: "ai-coaching", e: "lap-evidence", r: "racing-line", p: "driver-profile",
  q: "engineer-query",
};
const typeOf = (label: string) => TYPE_BY_LETTER[label[0]!.toLowerCase()]!;

function expectWithinLimits(running: readonly string[], size: number): void {
  expect(running.length).toBeLessThanOrEqual(size);
  for (const [type, { max }] of Object.entries(WORKER_JOB_TYPES)) {
    expect(running.filter((label) => typeOf(label) === type).length).toBeLessThanOrEqual(Math.min(max, size));
  }
  expect(running.filter((label) => WORKER_JOB_TYPES[typeOf(label)].priority === 2).length).toBeLessThanOrEqual(Math.max(1, size - 1));
}

test.each([
  { size: 1, blockers: "S1", order: "l1 l2 l3 l4 a1 a2 s5 c1 c2 c3 e1 p1 p2 p3 r1 r2" },
  { size: 4, blockers: "S1 S2 S3 S4", order: "l1 l2 l3 a1 l4 a2 s5 c1 c2 e1 p1 c3 p2 p3 r1 r2" },
  { size: 6, blockers: "S1 S2 S3 S4 A1 A2", order: "l1 l2 l3 a1 a2 s5 l4 c1 c2 e1 p1 p2 p3 c3 r1 r2" },
])("size $size starts eligible jobs by priority, then arrival, within every limit", async ({ size, blockers, order }) => {
  const { fleet, pool, submit } = setup({ size });
  const labels = [...blockers.split(" "), ..."p1 p2 p3 r1 r2 c1 c2 c3 e1 l1 l2 l3 l4 a1 a2 s5".split(" ")];
  for (const label of labels) void submit(typeOf(label), label);
  await settled();
  for (let finished = 0; finished < labels.length; finished++) {
    expectWithinLimits(fleet.labels().slice(finished), size);
    expect(pool.workerCount()).toBeLessThanOrEqual(size);
    fleet.started[finished]!.finish();
    await settled();
  }
  expect(fleet.labels().join(" ")).toBe(`${blockers} ${order}`);
});

test("waiting jobs start after aging while higher priority work never runs out", async () => {
  let time = 0;
  const { fleet, submit } = setup({ now: () => time });
  for (const label of ["s-a", "s-b", "l-a", "l-b"]) void submit(typeOf(label), label);
  void submit("ai-coaching", "coaching");
  void submit("driver-profile", "profile");
  for (const label of ["s-c", "l-c", "s-d", "l-d"]) void submit(typeOf(label), label);
  await settled();

  const startedAt = new Map<string, number>();
  for (let finished = 0; finished < 25; finished++) {
    time += 1_000;
    const label = `${finished % 2 ? "l" : "s"}-${finished}`;
    void submit(typeOf(label), label);
    fleet.started[finished]!.finish();
    await settled();
    for (const started of fleet.labels()) if (!startedAt.has(started)) startedAt.set(started, time);
  }
  expect(startedAt.get("coaching")).toBe(10_000);
  expect(startedAt.get("profile")).toBe(20_000);
});

test("a recording rejects its excluded jobs, limits the others, and queued work resumes when it ends", async () => {
  let recording = false;
  const { fleet, pool, submit } = setup({ isRecording: () => recording });
  const activity: boolean[] = [];
  pool.onActivityChange("driver-profile", (active) => activity.push(active));
  const profiles = Promise.allSettled([submit("driver-profile", "p1"), submit("driver-profile", "p2")]);
  const first = submit("scene-asset", "s1");
  void submit("scene-asset", "s2");
  const queuedProfile = submit("driver-profile", "p3");
  void submit("line-spread", "l1");
  void submit("line-spread", "l2");
  await settled();
  expect(fleet.labels()).toEqual(["p1", "p2", "s1", "s2"]);

  recording = true;
  await expect(queuedProfile).rejects.toMatchObject({ jobType: "driver-profile", reason: "recording" });
  for (const outcome of await profiles) expect(outcome).toMatchObject({ status: "rejected", reason: { reason: "recording" } });
  await settled();
  expect(fleet.started.slice(0, 2).map(({ worker }) => worker.terminated)).toEqual([true, true]);
  expect(activity).toEqual([true, false]);
  expect(fleet.labels()).toEqual(["p1", "p2", "s1", "s2"]);

  fleet.job("s1").finish();
  expect(await first).toBe("s1");
  await settled();
  expect(fleet.labels()).toEqual(["p1", "p2", "s1", "s2", "l1"]);
  await expect(submit("driver-profile", "p4")).rejects.toMatchObject({ reason: "recording" });

  recording = false;
  await eventually(() => fleet.labels().includes("l2"));
  void submit("driver-profile", "p5");
  await settled();
  expect(fleet.labels()).toEqual(["p1", "p2", "s1", "s2", "l1", "l2", "p5"]);
});

test("aborting drops a queued job, and a running one finishes unseen before its worker takes later work", async () => {
  const { fleet, pool, submit } = setup({ size: 1 });
  const runningAbort = new AbortController();
  const queuedAbort = new AbortController();
  const running = submit("line-spread", "running", runningAbort.signal);
  const queued = submit("line-spread", "queued", queuedAbort.signal);
  const later = submit("line-spread", "later");
  await settled();
  queuedAbort.abort();
  runningAbort.abort();
  await expect(queued).rejects.toMatchObject({ reason: "cancelled" });
  await expect(running).rejects.toMatchObject({ reason: "cancelled" });
  await expect(submit("line-spread", "too-late", runningAbort.signal)).rejects.toMatchObject({ reason: "cancelled" });
  await settled();
  expect(fleet.labels()).toEqual(["running"]);

  fleet.job("running").finish();
  await settled();
  fleet.job("later").finish();
  expect(await later).toBe("later");
  expect(fleet.labels()).toEqual(["running", "later"]);
  expect(pool.workerCount()).toBe(1);
  expect(fleet.workers).toHaveLength(1);
});

test("an aborted running job is not retried when it fails", async () => {
  const { fleet, submit } = setup({ size: 1 });
  const abort = new AbortController();
  const outcome = submit("line-spread", "running", abort.signal);
  await settled();
  abort.abort();
  await expect(outcome).rejects.toMatchObject({ reason: "cancelled" });
  fleet.job("running").worker.exit(1);
  await settled();
  void submit("line-spread", "later");
  await settled();
  expect(fleet.labels()).toEqual(["running", "later"]);
});

test("a job that reports an error is retried once", async () => {
  const { fleet, submit } = setup({ size: 1 });
  const outcome = submit("lap-evidence", "evidence");
  await settled();
  fleet.job("evidence").fail("first");
  await settled();
  fleet.job("evidence").fail("second");
  await expect(outcome).rejects.toMatchObject({ jobType: "lap-evidence", jobName: "test-job", reason: "worker-failed", message: expect.stringContaining("second") });
  expect(fleet.labels()).toEqual(["evidence", "evidence"]);
});

test("track segment edits rerun lap jobs on fresh workers and leave scene jobs alone", async () => {
  let revision = 0;
  const editSegments = () => { revision++; };
  const { fleet, pool, submit } = setup({ size: 1, segmentsRevision: () => revision });
  const lap = submit("line-spread", "lap");
  await settled();
  editSegments();
  fleet.job("lap").finish();
  await settled();
  expect(fleet.labels()).toEqual(["lap", "lap"]);
  expect(fleet.workers).toHaveLength(2);
  fleet.job("lap").finish();
  expect(await lap).toBe("lap");

  const scene = submit("scene-asset", "scene");
  await settled();
  editSegments();
  fleet.job("scene").finish();
  expect(await scene).toBe("scene");
  void submit("scene-asset", "next scene");
  await settled();
  fleet.job("next scene").finish();
  await settled();
  expect(fleet.workers).toHaveLength(2);

  void submit("line-spread", "next lap");
  await settled();
  expect(fleet.workers).toHaveLength(3);
  expect(fleet.job("next lap").worker).toBe(fleet.workers[2]!);
  expect(fleet.workers[1]!.messages.at(-1)).toEqual({ close: true });
  expect(pool.workerCount()).toBe(1);
});

test("lap invalidation and archive retirement reach busy and idle workers", async () => {
  const { fleet, pool, submit, invalidate, invalidationListeners } = setup({ size: 2 });
  const finished = submit("scene-asset", "finished");
  void submit("scene-asset", "busy");
  await settled();
  fleet.job("finished").finish();
  await finished;
  await settled();
  invalidate(987_654);
  pool.retireArchives();
  expect(fleet.workers).toHaveLength(2);
  for (const { messages } of fleet.workers) expect(messages.slice(-2)).toEqual([{ invalidate: 987_654 }, { retire: true }]);
  await pool.close();
  expect(invalidationListeners.size).toBe(0);
});

test("closing rejects running, queued and later jobs, and terminates workers that ignore the request", async () => {
  const { fleet, pool, submit } = setup({ size: 1 });
  fleet.ignoreClose = true;
  const outcomes = Promise.allSettled([submit("scene-asset", "running"), submit("ai-coaching", "queued")]);
  await settled();
  const closed = pool.close();
  for (const outcome of await outcomes) expect(outcome).toMatchObject({ status: "rejected", reason: { reason: "pool-closed" } });
  const [worker] = fleet.workers;
  expect(worker!.terminated).toBe(false);
  await closed;
  expect(worker!.messages.at(-1)).toEqual({ close: true });
  expect(worker!.terminated).toBe(true);
  expect(pool.workerCount()).toBe(0);
  expect(fleet.labels()).toEqual(["running"]);
  await expect(submit("scene-asset", "later")).rejects.toMatchObject({ jobType: "scene-asset", reason: "pool-closed" });
});

test("activity follows one job type and spans short gaps", async () => {
  const { fleet, pool, submit } = setup();
  const activity: boolean[] = [];
  pool.onActivityChange("driver-profile", (active) => activity.push(active));
  void submit("scene-asset", "scene");
  await settled();
  expect(activity).toEqual([]);
  for (const label of ["p1", "p2"]) {
    const profile = submit("driver-profile", label);
    await settled();
    fleet.job(label).finish();
    await profile;
  }
  expect(activity).toEqual([true]);
  await eventually(() => activity.length === 2);
  expect(activity).toEqual([true, false]);
});

test("the pool size leaves two cores free, up to four workers, unless a valid override is set", () => {
  const rejected: string[] = [];
  const reject = (override: string) => { rejected.push(override); };
  expect([1, 2, 3, 6, 8, 32].map((cores) => workerPoolSize(undefined, reject, cores))).toEqual([1, 1, 1, 4, 4, 4]);
  expect(["1", "8"].map((override) => workerPoolSize(override, reject, 6))).toEqual([1, 8]);
  expect(rejected).toEqual([]);
  expect(["0", "9", "2.5", "", "four"].map((override) => workerPoolSize(override, reject, 6))).toEqual([4, 4, 4, 4, 4]);
  expect(rejected).toEqual(["0", "9", "2.5", "", "four"]);
});
