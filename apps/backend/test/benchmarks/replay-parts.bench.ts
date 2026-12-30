import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { initDb } from "@raceiq/db/init";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { replaySummaryToken } from "@raceiq/lap-replay/server/lap-job-tokens";
import { SEMANTIC_REPLAY_MEDIA_TYPE, type ReplayPartsResponse } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { installWorkerPool, runWorkerJob } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../src/games/init";
import { lapRoutes } from "../../src/routes/laps/index";
import { createBackendWorkerPool } from "../../src/worker-pool/create";
import { iracingFramesFromIbt } from "../support/session-capture/generated-frames";
import { recordCapture, recordingFrames } from "../support/session-capture/record-capture";

/** Compares the wait for a whole replay with the wait for its first part: `bun apps/backend/test/benchmarks/replay-parts.bench.ts`. */
const CHILD_FLAG = "RACEIQ_REPLAY_PARTS_BENCH";
const SESSIONS = "packages/test-fixtures/artifacts/sessions";
const RECORDINGS = [
  { game: "f1-2025", frames: () => recordingFrames("f1-2025", `${SESSIONS}/f1-2025-2026-04-22T11-42-43-029Z/fixture.json`) },
  { game: "iracing", frames: () => iracingFramesFromIbt(`${SESSIONS}/iracing-navarra-mx5-2026-10-19.ibt`) },
  { game: "lmu", frames: () => recordingFrames("lmu", `${SESSIONS}/lmu-2026-10-22T21-59-41-929Z/fixture.json`) },
] as const;

async function fetchBytes(gameId: GameId, path: string, accept = "*/*"): Promise<ArrayBuffer> {
  const response = await lapRoutes.request(`/api/laps/${path}`, { headers: { "X-Game-Id": gameId, Accept: accept } });
  if (response.status !== 200) throw new Error(`${path}: ${response.status} ${await response.text()}`);
  return response.arrayBuffer();
}

async function timed<T>(work: () => Promise<T>): Promise<{ ms: number; result: T }> {
  const start = performance.now();
  const result = await work();
  return { ms: Math.round(performance.now() - start), result };
}

async function withNewWorkers<T>(work: () => Promise<T>): Promise<T> {
  const pool = createBackendWorkerPool({ size: 3 });
  installWorkerPool(pool);
  try {
    return await work();
  } finally {
    installWorkerPool(null);
    await pool.close();
  }
}

async function measure(gameId: GameId, lapId: number) {
  const readWhole = () => timed(() => fetchBytes(gameId, `${lapId}/semantic-telemetry`, SEMANTIC_REPLAY_MEDIA_TYPE));
  const whole = await withNewWorkers(async () => ({ cold: await readWhole(), warm: await readWhole() }));
  const parts = await withNewWorkers(async () => {
    // A job for a lap that does not exist only has to start a worker.
    const start = await timed(() => runWorkerJob(replaySummaryToken, { lapId: -1, meta: { processing: {} } as LapMeta, unit: "metric", suspensionStops: null, suspensionIdle: null }));
    const list = await timed(async () => JSON.parse(new TextDecoder().decode(await fetchBytes(gameId, `${lapId}/replay-parts`))) as ReplayPartsResponse);
    const { revision, parts: ranges } = list.result;
    const read = (index: number) => fetchBytes(gameId, `${lapId}/replay-parts/${index}?revision=${revision}`);
    const first = await timed(() => read(0));
    const others = await timed(() => Promise.all(ranges.slice(1).map((_, index) => read(index + 1))));
    const again = await timed(() => read(ranges.length >> 1));
    const summary = await timed(() => fetchBytes(gameId, `${lapId}/replay-summary?revision=${revision}`));
    return { start, ranges, list, first, others, again, summary };
  });
  const newWorker = await withNewWorkers(() => timed(() => fetchBytes(gameId, `${lapId}/replay-parts/0?revision=${parts.list.result.revision}`)));
  const megabytes = (bytes: number) => Math.round(bytes / 1e5) / 10;
  return {
    game: gameId, parts: parts.ranges.length, frames: parts.ranges.reduce((sum, { frameCount }) => sum + frameCount, 0),
    "whole ms": whole.cold.ms, "whole warm ms": whole.warm.ms, "worker start ms": parts.start.ms, "list ms": parts.list.ms, "part 0 ms": parts.first.ms, "other parts ms": parts.others.ms,
    "part again ms": parts.again.ms, "summary ms": parts.summary.ms, "part 0 new worker ms": newWorker.ms,
    "whole MB": megabytes(whole.cold.result.byteLength), "parts MB": megabytes([parts.first.result, ...parts.others.result].reduce((sum, { byteLength }) => sum + byteLength, 0)),
  };
}

async function run(): Promise<void> {
  await initDb();
  initGameAdapters();
  initServerGameAdapters();
  const rows = [];
  for (const { game, frames } of RECORDINGS) {
    const capture = await recordCapture(game, frames(), { lapLimit: 1 });
    await withNewWorkers(runUserCompressionNow);
    rows.push(await measure(game, capture.laps[0]!.lapId));
    await capture.dispose();
  }
  console.table(rows);
}

if (process.env[CHILD_FLAG]) {
  await run();
  process.exit(0);
}
const directory = await mkdtemp(join(tmpdir(), "raceiq-replay-parts-bench-"));
try {
  const child = Bun.spawn([process.execPath, import.meta.path], {
    cwd: resolve(import.meta.dir, "../../../.."), stdout: "inherit", stderr: "inherit",
    env: { ...process.env, [CHILD_FLAG]: "1", DATA_DIR: directory, DB_IN_MEMORY: undefined, RACEIQ_DISABLE_DATABASE: undefined, RACEIQ_TEST_MODE: undefined },
  });
  process.exitCode = await child.exited;
} finally {
  await rm(directory, { recursive: true, force: true });
}
