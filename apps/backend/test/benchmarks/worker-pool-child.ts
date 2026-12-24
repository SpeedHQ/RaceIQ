import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { RequestContext } from "@mastra/core/request-context";
import { CHAT_TURN_MESSAGES_KEY } from "@raceiq/assistant/ai/chat-message-context";
import { getCornerCoachingTool } from "@raceiq/assistant/mastra/tools/corner-coaching";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { getLapById, getLapsByIds, getSessionLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete, cacheGet, setCacheMaxBytes } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { clearSessionCaptureCache } from "@raceiq/backend-core/session-capture/source-loader";
import { db } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { lapMetrics } from "@raceiq/db/schema";
import { medianSorted } from "@raceiq/experiments/statistics";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { isCoachingPaceLap } from "@raceiq/shared/racing/lap-classification";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import { bindCornerCoaching } from "../../src/ai/corner-coaching";
import { loadDriverProfile } from "../../src/driver-profile/load";
import { loadCleanLapAggregate } from "../../src/experiments/lap-evidence/load";
import { initServerGameAdapters } from "../../src/games/init";
import { lapRoutes } from "../../src/routes/laps/index";
import { createBackendWorkerPool } from "../../src/worker-pool/create";
import { BENCH_GAME_ID, createBenchSessions, type BenchSession, type RecordingLayout } from "./worker-pool-fixture";
import { measureScene, type SceneMeasurement } from "./worker-pool-scene";

const PROBE_INTERVAL_MS = 1;
const IDLE_ATTEMPTS = 3;
const CLONE_REPEATS = 10;
/** Ten F1 laps exceed the default telemetry cache, so a fully cached request needs a larger one. */
const CACHE_BYTES = 1024 ** 3;

export interface ChildConfig {
  mode: "latency" | "memory";
  runs: number;
  idleMs: number;
  sceneAssetsPerKind: number;
  stallGateMs: number;
}

type PathName = "line spread" | "lap evidence" | "corner coaching";

interface PathSample {
  totalMs: number;
  decodeMs: number;
  analysisMs: number;
  cloneMs: number;
  stallMs: number;
}

export interface PathMeasurement {
  path: PathName;
  layout: RecordingLayout;
  state: "cold" | "cached";
  lapsRead: number;
  samples: PathSample[];
}

export interface IdleBaseline {
  medianGapMs: number;
  longestGapMs: number;
}

export interface LatencyReport {
  sessions: BenchSession[];
  idle: IdleBaseline;
  paths: PathMeasurement[];
  alignedLapSet: { layout: RecordingLayout; samplesMs: number[] }[];
  driverProfile: { laps: number; samplesMs: number[] };
  scene: SceneMeasurement;
}

export interface MemoryReport {
  baselineBytes: number;
  peakBytes: number;
  scene: SceneMeasurement;
}

interface PathResult {
  result: unknown;
  lapIds: number[];
}

interface BenchPath {
  name: PathName;
  run(session: BenchSession): Promise<PathResult>;
  /** Loads telemetry the way the path does today, as a main-thread reference that stays comparable after migration. */
  decode(lapIds: number[]): Promise<void>;
}

async function decodeOneByOne(lapIds: number[]): Promise<void> {
  for (const id of lapIds) if (!(await getLapById(id))?.telemetry.length) throw new Error(`Lap ${id} did not decode`);
}

async function decodeTogether(lapIds: number[]): Promise<void> {
  const loaded = await getLapsByIds(lapIds);
  if (loaded.length !== lapIds.length || loaded.some((lap) => lap.telemetry.length === 0)) throw new Error("Session laps did not decode");
}

async function requestLineSpread({ sessionId, lapIds }: BenchSession): Promise<PathResult> {
  const query = new URLSearchParams({ gameId: BENCH_GAME_ID, sessionId: String(sessionId), lapIds: lapIds.join(",") });
  const response = await lapRoutes.request(`/api/laps/review-line-spread?${query}`);
  if (response.status !== 200) throw new Error(`Line spread returned HTTP ${response.status}: ${await response.text()}`);
  const result = await response.json() as { fracs: number[] };
  if (result.fracs.length === 0) throw new Error("Line spread returned no trace");
  return { result, lapIds };
}

async function loadLapEvidence({ experimentId }: BenchSession): Promise<PathResult> {
  const result = await loadCleanLapAggregate(experimentId);
  if (!result.ok || result.lapIds.length < 2) throw new Error("Lap evidence did not use several clean laps");
  return { result, lapIds: result.lapIds };
}

async function readCornerCoaching({ sessionId, lapIds }: BenchSession): Promise<PathResult> {
  const roster = (await getSessionLaps(BENCH_GAME_ID, sessionId)).filter((lap) => lapIds.includes(lap.id));
  const eligible = roster.filter(isCoachingPaceLap);
  const target = eligible.toSorted((a, b) => b.lapTime - a.lapTime)[0];
  if (!target) throw new Error("No lap is eligible for corner coaching");
  const context = bindLapScope(new RequestContext(), roster.map((lap) => lap.id), BENCH_GAME_ID);
  context.set(CHAT_TURN_MESSAGES_KEY, [{ role: "user", content: "Where should I brake later?" }]);
  bindCornerCoaching(context, { branchLaps: roster });
  const result = await getCornerCoachingTool.execute!({ lapId: target.id, kinds: ["brake", "line"] }, { requestContext: context }) as
    { available: boolean; reason?: string; corners?: { timedLaps: number }[] }[];
  for (const lookup of result) {
    if (!lookup.available) throw new Error(`Corner coaching unavailable: ${lookup.reason}`);
    if (!lookup.corners?.some((corner) => corner.timedLaps > 0)) throw new Error("Corner coaching compared no laps");
  }
  return { result, lapIds: [target.id, ...eligible.filter((lap) => lap.id !== target.id).map((lap) => lap.id)] };
}

const PATHS: BenchPath[] = [
  { name: "line spread", run: requestLineSpread, decode: decodeTogether },
  { name: "lap evidence", run: loadLapEvidence, decode: decodeOneByOne },
  { name: "corner coaching", run: readCornerCoaching, decode: decodeOneByOne },
];

async function elapsed(work: () => Promise<unknown>): Promise<number> {
  const started = performance.now();
  await work();
  return performance.now() - started;
}

interface Probed<T> {
  value: T;
  totalMs: number;
  gapsMs: number[];
}

/** Records the time between timer callbacks; a blocked main thread shows up as one long gap. */
async function withStallProbe<T>(work: () => Promise<T>): Promise<Probed<T>> {
  const gapsMs: number[] = [];
  let last = performance.now();
  const tick = () => {
    const now = performance.now();
    gapsMs.push(now - last);
    last = now;
  };
  const timer = setInterval(tick, PROBE_INTERVAL_MS);
  try {
    await Bun.sleep(20);
    gapsMs.length = 0;
    last = performance.now();
    const started = last;
    const value = await work();
    const totalMs = performance.now() - started;
    tick();
    return { value, totalMs, gapsMs };
  } finally {
    clearInterval(timer);
  }
}

async function measureIdle({ idleMs, stallGateMs }: ChildConfig): Promise<IdleBaseline> {
  for (let attempt = 0; attempt < IDLE_ATTEMPTS; attempt++) {
    Bun.gc(true);
    const { gapsMs } = await withStallProbe(() => Bun.sleep(idleMs));
    const baseline = { medianGapMs: medianSorted(gapsMs.toSorted((a, b) => a - b)), longestGapMs: Math.max(...gapsMs) };
    if (baseline.longestGapMs - baseline.medianGapMs <= stallGateMs) return baseline;
  }
  throw new Error(`The idle main thread already stalls for more than ${stallGateMs} ms; close other programs and retry`);
}

function clearTelemetry(sessions: readonly BenchSession[]): void {
  for (const { lapIds } of sessions) for (const id of lapIds) cacheDelete(id);
  clearSessionCaptureCache();
  Bun.gc(true);
}

function cloneMs(result: unknown): number {
  const started = performance.now();
  for (let repeat = 0; repeat < CLONE_REPEATS; repeat++) structuredClone(result);
  return (performance.now() - started) / CLONE_REPEATS;
}

async function measurePath(path: BenchPath, session: BenchSession, sessions: BenchSession[], idle: IdleBaseline) {
  const sample = (run: Probed<PathResult>, decodeMs: number): PathSample => ({
    totalMs: run.totalMs,
    decodeMs,
    analysisMs: Math.max(0, run.totalMs - decodeMs),
    cloneMs: cloneMs(run.value.result),
    stallMs: Math.max(0, run.gapsMs.reduce((longest, gap) => Math.max(longest, gap), 0) - idle.medianGapMs),
  });

  clearTelemetry(sessions);
  const cold = await withStallProbe(() => path.run(session));
  const { lapIds } = cold.value;
  clearTelemetry(sessions);
  const coldDecodeMs = await elapsed(() => path.decode(lapIds));

  if (lapIds.some((id) => !cacheGet(id))) throw new Error(`${path.name}: laps are not fully cached`);
  const cachedDecodeMs = await elapsed(() => path.decode(lapIds));
  await path.run(session);
  Bun.gc(true);
  const cached = await withStallProbe(() => path.run(session));
  return { lapsRead: lapIds.length, cold: sample(cold, coldDecodeMs), cached: sample(cached, cachedDecodeMs) };
}

async function requestAlignedLapSet({ lapIds }: BenchSession): Promise<void> {
  const response = await lapRoutes.request("/api/laps/aligned-telemetry", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids: lapIds, step: 1 }),
  });
  const body = await response.arrayBuffer();
  if (response.status !== 200 || body.byteLength === 0) throw new Error(`Aligned lap set returned HTTP ${response.status}`);
  if (response.headers.get("X-RaceIQ-Cache") !== "MISS") throw new Error("Aligned lap set came from the cache");
}

/** Dropping the laps from the telemetry cache also drops their cached driving styles. */
async function resetDriverProfile(sessions: readonly BenchSession[]): Promise<void> {
  clearTelemetry(sessions);
  await db.delete(lapMetrics).run();
}

async function buildDriverProfile(): Promise<void> {
  await loadDriverProfile({ gameId: BENCH_GAME_ID, computeMissingInsights: true });
  const analysed = await db.select({ lapId: lapMetrics.lapId }).from(lapMetrics).all();
  if (analysed.length === 0) throw new Error("The driver profile analysed no laps");
}

async function measureLatency(config: ChildConfig, sessions: BenchSession[]): Promise<LatencyReport> {
  setCacheMaxBytes(CACHE_BYTES);
  const idle = await measureIdle(config);
  const paths = PATHS.flatMap((path) => sessions.map((session) => ({
    path, session,
    cold: { path: path.name, layout: session.layout, state: "cold", lapsRead: 0, samples: [] } as PathMeasurement,
    cached: { path: path.name, layout: session.layout, state: "cached", lapsRead: 0, samples: [] } as PathMeasurement,
  })));
  const alignedLapSet = sessions.map((session) => ({ session, samplesMs: [] as number[] }));
  const profileMs: number[] = [];

  for (let run = 0; run < config.runs; run++) {
    for (const { path, session, cold, cached } of paths) {
      const measured = await measurePath(path, session, sessions, idle);
      cold.lapsRead = cached.lapsRead = measured.lapsRead;
      cold.samples.push(measured.cold);
      cached.samples.push(measured.cached);
    }
    for (const { session, samplesMs } of alignedLapSet) {
      clearTelemetry(sessions);
      samplesMs.push(await elapsed(() => requestAlignedLapSet(session)));
    }
    await resetDriverProfile(sessions);
    profileMs.push(await elapsed(buildDriverProfile));
  }

  clearTelemetry(sessions);
  return {
    sessions, idle,
    paths: paths.flatMap(({ cold, cached }) => [cold, cached]),
    alignedLapSet: alignedLapSet.map(({ session, samplesMs }) => ({ layout: session.layout, samplesMs })),
    driverProfile: { laps: sessions.reduce((sum, { lapIds }) => sum + lapIds.length, 0), samplesMs: profileMs },
    scene: await measureScene(config.sceneAssetsPerKind),
  };
}

async function measureMemory(config: ChildConfig, sessions: BenchSession[]): Promise<MemoryReport> {
  const bundle = sessions.find(({ layout }) => layout === "bundle")!;
  await resetDriverProfile(sessions);
  const shared = new SharedArrayBuffer(Float64Array.BYTES_PER_ELEMENT);
  const peak = new Float64Array(shared);
  const sampler = new Worker(new URL("./worker-pool-rss-sampler.ts", import.meta.url), { workerData: shared });
  await new Promise<void>((resolve, reject) => {
    sampler.once("message", () => resolve());
    sampler.once("error", reject);
  });
  const baselineBytes = process.memoryUsage.rss();
  const [scene] = await Promise.all([
    measureScene(config.sceneAssetsPerKind),
    requestAlignedLapSet(bundle),
    buildDriverProfile(),
    ...PATHS.map((path) => path.run(bundle)),
  ]);
  const peakBytes = peak[0]!;
  await sampler.terminate();
  if (peakBytes < baselineBytes) throw new Error("Peak memory was not sampled");
  return { baselineBytes, peakBytes, scene };
}

async function main(): Promise<void> {
  const directory = process.argv[2]!;
  const config = JSON.parse(process.argv[3]!) as ChildConfig;
  const sessionsFile = Bun.file(join(directory, "sessions.json"));
  initGameAdapters();
  initServerGameAdapters();
  await initDb();
  installWorkerPool(createBackendWorkerPool());
  if (config.mode === "latency") {
    const sessions = await createBenchSessions();
    await Bun.write(sessionsFile, JSON.stringify(sessions));
    await Bun.write(join(directory, "latency.json"), JSON.stringify(await measureLatency(config, sessions)));
  } else {
    const sessions = await sessionsFile.json() as BenchSession[];
    await Bun.write(join(directory, "memory.json"), JSON.stringify(await measureMemory(config, sessions)));
  }
}

try {
  await main();
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
