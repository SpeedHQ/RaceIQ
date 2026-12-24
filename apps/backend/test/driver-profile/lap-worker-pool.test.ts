import { afterEach, expect, test } from "bun:test";
import { rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { inArray } from "drizzle-orm";
import { summariseLapStyle } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import { localizeInsightSpeeds } from "@raceiq/analysis-core/racing/analysis/laps/insights/driving-core";
import { getLapMetaForProfileScope, getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { buildDriverTrend } from "@raceiq/backend-core/driver-profile/trend";
import { analyzeLap, invalidateLapInsights } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { db } from "@raceiq/db";
import { lapMetrics } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { saveTrackFacts, saveTrackGeometry } from "@raceiq/shared/racing/tracks/storage/meta";
import { buildDriverFingerprint } from "../../src/driver-profile/fingerprint";
import { createDriverLapPool, DriverLapError, type DriverLapPool } from "../../src/driver-profile/lap-worker-pool";
import { loadDriverProfile } from "../../src/driver-profile/load";
import { initServerGameAdapters } from "../../src/games/init";
import { recordFmSession, type RecordedFmLap } from "./support/fm-recording";

initGameAdapters();
initServerGameAdapters();

const gameId = "fm-2023";
const sessions: { sessionId: number; rawFile: string }[] = [];
const pools: DriverLapPool[] = [];

afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
  for (const { sessionId, rawFile } of sessions.splice(0)) {
    await deleteSession(sessionId);
    rmSync(rawFile, { force: true });
  }
});

async function record(...laps: RecordedFmLap[]) {
  const session = await recordFmSession(laps);
  sessions.push(session);
  return session;
}

function pool(options: Parameters<typeof createDriverLapPool>[0] = {}): DriverLapPool {
  const created = createDriverLapPool({ isRecording: () => false, ...options });
  pools.push(created);
  return created;
}

/** Records the laps and scans each worker request carries; `afterRun` fires before the caller sees the result. */
function observed(target: DriverLapPool, afterRun: () => void = () => {}): { lapPool: DriverLapPool; requests: number[][]; scans: number[] } {
  const requests: number[][] = [];
  const scans: number[] = [];
  return {
    requests,
    scans,
    lapPool: {
      ...target,
      async run(request, signal) {
        requests.push(request.laps.map(({ lapId }) => lapId));
        scans.push(...request.laps.filter(({ work }) => work !== "style").map(({ lapId }) => lapId));
        const results = await target.run(request, signal);
        afterRun();
        return results;
      },
    },
  };
}

const style = (...lapIds: number[]) => ({ laps: lapIds.map((lapId) => ({ lapId, work: "style" as const })) });
const exitingWorker = () => new Worker(new URL("./support/exiting-lap-worker.ts", import.meta.url));
const silentWorker = () => new Worker(new URL("./support/silent-lap-worker.ts", import.meta.url));
const profileWorker = () => new Worker(new URL("../../src/driver-profile/lap-worker-entry.ts", import.meta.url));

async function eventually(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("Condition was not reached");
    await Bun.sleep(10);
  }
}

test("worker results match an in-process profile, in order, with undecodable and short laps dropped", async () => {
  const settings = loadSettings();
  saveSettings({ ...settings, unit: "imperial" });
  try {
    const good = await record({ frames: 90, coastFrames: 60 }, { frames: 120, coastFrames: 30 }, { frames: 10, coastFrames: 0 }, { frames: 150, coastFrames: 100 });
    const corrupt = await record({ frames: 60, coastFrames: 60 });
    rmSync(corrupt.rawFile);
    const [first, second, short, last] = good.lapIds;

    const profile = await loadDriverProfile({ gameId, computeMissingInsights: true, lapPool: pool({ size: 3 }) });

    const candidates = await getLapMetaForProfileScope(gameId);
    const usable = (await getLapsByIds(candidates.map((lap) => lap.id))).filter((lap) => !lap.parseError && lap.telemetry.length >= 30);
    const expected = buildDriverFingerprint({
      scope: { kind: "global", gameId, carId: null, trackId: null },
      laps: usable.map((lap) => candidates.find((candidate) => candidate.id === lap.id)!),
      perLapInsights: await Promise.all(usable.map(async (lap) => localizeInsightSpeeds((await analyzeLap(lap, false)).scan.insights, "imperial"))),
      perLapStyle: usable.map((lap) => summariseLapStyle(lap.telemetry, lap.gameId)),
      trend: buildDriverTrend(candidates),
      pool: { candidates: candidates.length, droppedNoTelemetry: candidates.length - usable.length },
    });
    expect(profile).toEqual(expected);
    const ownIds = new Set([...good.lapIds, ...corrupt.lapIds]);
    expect(usable.map((lap) => lap.id).filter((id) => ownIds.has(id))).toEqual([last!, second!, first!]);
    expect(profile.laps.droppedNoTelemetry).toBeGreaterThanOrEqual(2);
    expect(profile.detectors.some((detector) => detector.id === "driving-coasting")).toBe(true);

    const stored = await db.select({ lapId: lapMetrics.lapId }).from(lapMetrics).where(inArray(lapMetrics.lapId, [...ownIds])).all();
    expect(stored.map((row) => row.lapId).sort((a, b) => a - b)).toEqual([first!, second!, last!]);
    expect(stored.some((row) => row.lapId === short)).toBe(false);
  } finally {
    saveSettings(settings);
  }
});

test("concurrent requests scan each missing lap once and agree", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 }, { frames: 120, coastFrames: 60 });
  const { lapPool, scans } = observed(pool({ size: 2 }));
  const [left, right] = await Promise.all([
    loadDriverProfile({ gameId, computeMissingInsights: true, lapPool }),
    loadDriverProfile({ gameId, computeMissingInsights: true, lapPool }),
  ]);
  expect(left).toEqual(right);
  expect(scans.filter((id) => lapIds.includes(id)).sort((a, b) => a - b)).toEqual(lapIds);
});

test("background loads neither scan nor store missing insights", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 });
  const { lapPool, scans } = observed(pool());
  const profile = await loadDriverProfile({ gameId, lapPool });
  expect(profile.laps.lapIds).toContain(lapIds[0]!);
  expect(scans).toEqual([]);
  expect(await db.select().from(lapMetrics).where(inArray(lapMetrics.lapId, lapIds)).all()).toEqual([]);
});

test("a worker that exits during a lap is replaced and the lap retried once", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 });
  let spawned = 0;
  const lapPool = pool({ size: 1, createWorker: () => ++spawned === 1 ? exitingWorker() : profileWorker() });
  const profile = await loadDriverProfile({ gameId, computeMissingInsights: true, lapPool });
  expect(profile.laps.lapIds).toContain(lapIds[0]!);
  expect(spawned).toBe(2);
});

test("a second worker exit rejects the profile with an error naming the laps", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 }, { frames: 90, coastFrames: 60 });
  let spawned = 0;
  const lapPool = pool({ size: 1, createWorker: () => { spawned++; return exitingWorker(); } });
  const error = await loadDriverProfile({ gameId, computeMissingInsights: true, lapPool }).then(() => null, (cause: unknown) => cause);
  expect(error).toBeInstanceOf(DriverLapError);
  expect(error).toMatchObject({ lapIds: lapIds.toReversed(), reason: "worker-failed" });
  expect((error as DriverLapError).message).toContain(`laps ${lapIds[1]}, ${lapIds[0]}`);
  expect(spawned).toBe(2);
  expect(lapPool.workerCount()).toBe(0);
});

test("a lap that never finishes times out on both attempts", async () => {
  let spawned = 0;
  const lapPool = pool({ size: 1, lapTimeoutMs: 100, createWorker: () => { spawned++; return silentWorker(); } });
  await expect(lapPool.run(style(7))).rejects.toMatchObject({ lapIds: [7], reason: "worker-failed", message: expect.stringContaining("timed out") });
  expect(spawned).toBe(2);
});

test("workers start on demand, stop when idle, and start again for later laps", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 });
  const lapPool = pool({ size: 1, idleShutdownMs: 50 });
  expect(lapPool.workerCount()).toBe(0);
  const first = await lapPool.run(style(...lapIds));
  expect(first).toMatchObject([{ lapId: lapIds[0], parseError: null, analysis: null }]);
  await eventually(() => lapPool.workerCount() === 0);
  expect(await lapPool.run(style(...lapIds))).toEqual(first);
});

test("only one request runs at a time while recording", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 }, { frames: 90, coastFrames: 60 }, { frames: 90, coastFrames: 60 });
  const run = (lapPool: DriverLapPool) => lapIds.map((lapId) => lapPool.run(style(lapId)));

  const recording = pool({ size: 3, isRecording: () => true });
  const limited = run(recording);
  expect(recording.workerCount()).toBe(1);
  expect((await Promise.all(limited)).every(([result]) => result?.style)).toBe(true);
  expect(recording.workerCount()).toBe(1);

  const unrestricted = pool({ size: 3 });
  const parallel = run(unrestricted);
  expect(unrestricted.workerCount()).toBe(3);
  await Promise.all(parallel);
});

test("closing rejects running, queued, and later laps and leaves no worker", async () => {
  const lapPool = pool({ size: 1, createWorker: () => silentWorker() });
  const outcomes = Promise.allSettled([1, 2].map((lapId) => lapPool.run(style(lapId))));
  await lapPool.close();
  for (const [index, outcome] of (await outcomes).entries()) {
    expect(outcome).toMatchObject({ status: "rejected", reason: { lapIds: [index + 1], reason: "pool-closed" } });
  }
  expect(lapPool.workerCount()).toBe(0);
  await expect(lapPool.run(style(3))).rejects.toMatchObject({ lapIds: [3], reason: "pool-closed" });
});

test("aborting drops a queued lap without disturbing the running one", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 });
  const lapPool = pool({ size: 1 });
  const running = lapPool.run(style(...lapIds));
  const abort = new AbortController();
  const queued = lapPool.run(style(2), abort.signal);
  abort.abort();
  await expect(queued).rejects.toMatchObject({ lapIds: [2], reason: "cancelled" });
  expect((await running)[0]?.frameCount).toBeGreaterThanOrEqual(30);
});

test("laps of one unsplit recording share a request, and unchanged laps need none on the next load", async () => {
  const { lapIds, rawFile } = await record({ frames: 90, coastFrames: 60 }, { frames: 10, coastFrames: 0 }, { frames: 120, coastFrames: 60 });
  const { lapPool, requests } = observed(pool({ size: 2 }));
  const load = async () => {
    requests.length = 0;
    const profile = await loadDriverProfile({ gameId, computeMissingInsights: true, lapPool });
    return { profile, requested: requests.filter((ids) => ids.some((id) => lapIds.includes(id))).map((ids) => ids.toSorted((a, b) => a - b)) };
  };

  const first = await load();
  expect(first.requested).toEqual([lapIds]);
  const second = await load();
  expect(second.requested).toEqual([]);
  expect(second.profile).toEqual(first.profile);

  cacheDelete(lapIds[0]!);
  const invalidated = await load();
  expect(invalidated.requested).toEqual([[lapIds[0]!]]);
  expect(invalidated.profile).toEqual(first.profile);
  expect((await load()).requested).toEqual([]);

  utimesSync(rawFile, new Date(1_000_000), new Date(1_000_000));
  expect((await load()).requested).toEqual([lapIds]);
});

test("a lap invalidated while a worker holds it is not cached", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 });
  const lapId = lapIds[0]!;
  const target = pool({ size: 1 });
  const invalidating = observed(target, () => { cacheDelete(lapId); });
  await loadDriverProfile({ gameId, lapPool: invalidating.lapPool });
  expect(invalidating.requests.flat()).toContain(lapId);

  const following = observed(target);
  await loadDriverProfile({ gameId, lapPool: following.lapPool });
  expect(following.requests.flat()).toContain(lapId);
});

test("insights invalidated while a worker scans are not stored as current", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 });
  const lapId = lapIds[0]!;
  const target = pool({ size: 1 });
  const load = async (afterRun?: () => void) => {
    const { lapPool, scans } = observed(target, afterRun);
    await loadDriverProfile({ gameId, computeMissingInsights: true, lapPool });
    return scans.includes(lapId);
  };
  const invalidations: Promise<void>[] = [];
  const invalidate = () => { invalidations.push(invalidateLapInsights(gameId, "2", "1")); };

  expect(await load(invalidate)).toBe(true);
  await Promise.all(invalidations);
  expect(await db.select().from(lapMetrics).where(inArray(lapMetrics.lapId, lapIds)).all()).toEqual([]);

  expect(await load()).toBe(true);
  expect(await load()).toBe(false);

  await invalidateLapInsights(gameId, "2", "1");
  expect(await load(invalidate)).toBe(true);
  await Promise.all(invalidations);
  expect(await load()).toBe(true);
  expect(await load()).toBe(false);
});

test("undecodable laps are retried on every load", async () => {
  const { lapIds, rawFile } = await record({ frames: 60, coastFrames: 60 });
  rmSync(rawFile);
  const { lapPool, requests } = observed(pool({ size: 1 }));
  await loadDriverProfile({ gameId, lapPool });
  await loadDriverProfile({ gameId, lapPool });
  expect(requests.flat().filter((id) => id === lapIds[0])).toHaveLength(2);
});

test("track segments edited while a worker is alive reach the next and the running analysis", async () => {
  const slug = "driver-profile-worker-test";
  const saveCorner = (name: string) => saveTrackFacts(slug, { slug, track: slug, layout: "test", layoutName: "Test", name: "Test", corners: [{ number: 1, name }] });
  try {
    saveCorner("Before");
    saveTrackGeometry(slug, gameId, { segments: [{ key: "t1", startFrac: 0, endFrac: 1 }] });
    const session = await recordFmSession([{ frames: 90, coastFrames: 60 }], slug);
    sessions.push(session);
    const lapPool = pool({ size: 1 });
    const cornerName = async (results: ReturnType<DriverLapPool["run"]>) => (await results)[0]?.analysis?.metrics?.segmentStats[0]?.name;
    const analyze = () => lapPool.run({ laps: [{ lapId: session.lapIds[0]!, work: "metrics" }] });

    expect(await cornerName(analyze())).toBe("Before");
    saveCorner("After");
    expect(await cornerName(analyze())).toBe("After");
    const running = analyze();
    saveCorner("During");
    expect(await cornerName(running)).toBe("During");
  } finally {
    rmSync(join(SHARED_DIR, "tracks", "meta", `${slug}.json`), { force: true });
    rmSync(join(SHARED_DIR, "tracks", gameId, `${slug}-segments.json`), { force: true });
  }
});
