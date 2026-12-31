import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inArray, notInArray } from "drizzle-orm";
import { summariseLapStyle } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import { localizeInsightSpeeds } from "@raceiq/analysis-core/racing/analysis/laps/insights/driving-core";
import { getLapMetaForProfileScope, getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { buildDriverTrend } from "@raceiq/backend-core/driver-profile/trend";
import { analyzeLap, invalidateLapInsights } from "@raceiq/backend-core/lap-analysis/metrics-store";
import { isSessionActive, registerActiveSessionQuery } from "@raceiq/backend-core/session-capture/session-activity";
import { db } from "@raceiq/db";
import { listDriverProfileRuns } from "@raceiq/db/driver-profile-queries";
import { driverProfileRuns, lapMetrics } from "@raceiq/db/schema";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { gameCatalogDir, SHARED_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { saveTrackFacts, saveTrackGeometry } from "@raceiq/shared/racing/tracks/storage/meta";
import { installWorkerPool, runWorkerJob } from "@raceiq/worker-pool/client";
import type { WorkerPool, WorkerPoolOptions } from "@raceiq/worker-pool/pool";
import { driverProfilerAgent } from "../../../src/ai/agents";
import { buildDriverFingerprint } from "../../../src/driver-profile/fingerprint";
import { driverLapsJob } from "../../../src/driver-profile/lap-job";
import { loadDriverProfile, pooledDriverLaps, type DriverLapRunner } from "../../../src/driver-profile/load";
import { notifyDriverProfileLap } from "../../../src/driver-profile/runner";
import { initServerGameAdapters } from "../../../src/games/init";
import { driverRoutes } from "../../../src/routes/driver-routes";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { recordFmSession, type RecordedFmLap } from "../../support/driver-profile/fm-recording";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";

initGameAdapters();
initServerGameAdapters();

const gameId = "fm-2023";
const sessions: { sessionId: number; rawFile: string }[] = [];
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
  installWorkerPool(null);
  await Promise.all(pools.splice(0).map((pool) => pool.close()));
  for (const { sessionId, rawFile } of sessions.splice(0)) {
    await deleteSession(sessionId);
    rmSync(rawFile, { force: true });
  }
});

async function record(...laps: RecordedFmLap[]) {
  const session = await recordFmSession(laps);
  await attributeSessionToSelf(session.sessionId);
  sessions.push(session);
  return session;
}

function install(options: Partial<WorkerPoolOptions> = {}): WorkerPool {
  const pool = createBackendWorkerPool({ size: 2, isRecording: () => false, ...options });
  pools.push(pool);
  installWorkerPool(pool);
  return pool;
}

/** Records the laps and scans each worker request carries; `afterRun` fires before the caller sees the result. */
function observed(afterRun: () => void = () => {}): { lapRunner: DriverLapRunner; requests: number[][]; scans: number[] } {
  const requests: number[][] = [];
  const scans: number[] = [];
  return {
    requests,
    scans,
    lapRunner: {
      concurrency: 2,
      async run(request, signal) {
        requests.push(request.laps.map(({ lapId }) => lapId));
        scans.push(...request.laps.filter(({ work }) => work !== "style").map(({ lapId }) => lapId));
        const results = await pooledDriverLaps.run(request, signal);
        afterRun();
        return results;
      },
    },
  };
}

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

    install({ size: 3 });
    const profile = await loadDriverProfile({ gameId, computeMissingInsights: true });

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
  install();
  const { lapRunner, scans } = observed();
  const [left, right] = await Promise.all([
    loadDriverProfile({ gameId, computeMissingInsights: true, lapRunner }),
    loadDriverProfile({ gameId, computeMissingInsights: true, lapRunner }),
  ]);
  expect(left).toEqual(right);
  expect(scans.filter((id) => lapIds.includes(id)).sort((a, b) => a - b)).toEqual(lapIds);
});

test("background loads neither scan nor store missing insights", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 });
  install();
  const { lapRunner, scans } = observed();
  const profile = await loadDriverProfile({ gameId, lapRunner });
  expect(profile.laps.lapIds).toContain(lapIds[0]!);
  expect(scans).toEqual([]);
  expect(await db.select().from(lapMetrics).where(inArray(lapMetrics.lapId, lapIds)).all()).toEqual([]);
});

test("no worker starts while recording, and laps are processed afterwards", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 });
  let recording = true;
  const pool = install({ isRecording: () => recording });
  await expect(loadDriverProfile({ gameId, computeMissingInsights: true })).rejects.toMatchObject({ reason: "recording" });
  expect(pool.workerCount()).toBe(0);

  recording = false;
  const profile = await loadDriverProfile({ gameId, computeMissingInsights: true });
  expect(profile.laps.lapIds).toContain(lapIds[0]!);

  recording = true;
  expect(await loadDriverProfile({ gameId, computeMissingInsights: true })).toEqual(profile);
});

test("the profile route reports a conflict while recording", async () => {
  await record({ frames: 90, coastFrames: 60 });
  install({ isRecording: isSessionActive });
  registerActiveSessionQuery(() => true);
  try {
    const response = await driverRoutes.request("/api/drivers/profile", { headers: { "X-Game-Id": gameId } });
    expect(response.status).toBe(409);
  } finally {
    registerActiveSessionQuery(() => false);
  }
});

test("a background profile waits for the recording to end", async () => {
  const settings = loadSettings();
  const previousRuns = (await listDriverProfileRuns({ gameId }, 100)).map((run) => run.id);
  const generate = spyOn(driverProfilerAgent, "generate").mockRejectedValue(new Error("test stop"));
  install({ isRecording: isSessionActive });
  let recordingChecks = 0;
  registerActiveSessionQuery(() => { recordingChecks++; return true; });
  saveSettings({ ...settings, driverProfileProvider: "openai-compatible", driverProfileModel: "test-model", driverProfileBackgroundEnabled: true });
  try {
    await record({ frames: 90, coastFrames: 60 });
    for (let lap = 0; lap < 7; lap++) notifyDriverProfileLap(gameId);
    await eventually(() => recordingChecks > 0);
    expect(generate).not.toHaveBeenCalled();
    expect(await listDriverProfileRuns({ gameId }, 100)).toHaveLength(previousRuns.length);

    registerActiveSessionQuery(() => false);
    await eventually(() => generate.mock.calls.length > 0);
    expect(await listDriverProfileRuns({ gameId }, 100)).toHaveLength(previousRuns.length + 1);
    await eventually(() => generate.mock.settledResults[0]?.type === "rejected");
    expect(generate).toHaveBeenCalledTimes(1);
  } finally {
    registerActiveSessionQuery(() => false);
    saveSettings(settings);
    generate.mockRestore();
    await db.delete(driverProfileRuns).where(notInArray(driverProfileRuns.id, previousRuns));
  }
});

test("laps of one unsplit recording share a request, and unchanged laps need none on the next load", async () => {
  const { lapIds, rawFile } = await record({ frames: 90, coastFrames: 60 }, { frames: 10, coastFrames: 0 }, { frames: 120, coastFrames: 60 });
  install();
  const { lapRunner, requests } = observed();
  const load = async () => {
    requests.length = 0;
    const profile = await loadDriverProfile({ gameId, computeMissingInsights: true, lapRunner });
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
  install({ size: 1 });
  const invalidating = observed(() => { cacheDelete(lapId); });
  await loadDriverProfile({ gameId, lapRunner: invalidating.lapRunner });
  expect(invalidating.requests.flat()).toContain(lapId);

  const following = observed();
  await loadDriverProfile({ gameId, lapRunner: following.lapRunner });
  expect(following.requests.flat()).toContain(lapId);
});

test("insights invalidated while a worker scans are not stored as current", async () => {
  const { lapIds } = await record({ frames: 90, coastFrames: 60 });
  const lapId = lapIds[0]!;
  install({ size: 1 });
  const load = async (afterRun?: () => void) => {
    const { lapRunner, scans } = observed(afterRun);
    await loadDriverProfile({ gameId, computeMissingInsights: true, lapRunner });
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
  install({ size: 1 });
  const { lapRunner, requests } = observed();
  await loadDriverProfile({ gameId, lapRunner });
  await loadDriverProfile({ gameId, lapRunner });
  expect(requests.flat().filter((id) => id === lapIds[0])).toHaveLength(2);
});

test("track segments edited while a worker is alive reach the next and the running analysis", async () => {
  const slug = "driver-profile-worker-test";
  const saveCorner = (name: string) => saveTrackFacts(slug, { slug, track: slug, layout: "test", layoutName: "Test", name: "Test", corners: [{ number: 1, name }] });
  try {
    saveCorner("Before");
    saveTrackGeometry(slug, gameId, { segments: [{ key: "t1", startFrac: 0, endFrac: 1 }] });
    const session = await recordFmSession([{ frames: 90, coastFrames: 60 }], slug);
    await attributeSessionToSelf(session.sessionId);
    sessions.push(session);
    install({ size: 1 });
    const cornerName = async (results: ReturnType<DriverLapRunner["run"]>) => (await results)[0]?.analysis?.metrics?.segmentStats[0]?.name;
    const analyze = () => runWorkerJob(driverLapsJob, { laps: [{ lapId: session.lapIds[0]!, work: "metrics" }] });

    expect(await cornerName(analyze())).toBe("Before");
    saveCorner("After");
    expect(await cornerName(analyze())).toBe("After");
    const running = analyze();
    saveCorner("During");
    expect(await cornerName(running)).toBe("During");
  } finally {
    rmSync(join(SHARED_DIR, "tracks", "meta", `${slug}.json`), { force: true });
    rmSync(join(gameCatalogDir(gameId), "tracks", `${slug}-segments.json`), { force: true });
  }
});
