import { join } from "node:path";
import { cornerPassJob, cornerPassRange, type ComparedCorner } from "@raceiq/assistant/ai/corner-passes";
import { runLapRangeJob } from "@raceiq/backend-core/db/lap-range-fan-out";
import { getLapSliceSource } from "@raceiq/backend-core/db/lap-range-queries";
import { runUserCompressionNow } from "@raceiq/backend-core/session-capture/compressor";
import { client } from "@raceiq/db";
import { initDb } from "@raceiq/db/init";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { ReplayWindowRequest, ReplayWindowResponse } from "@raceiq/lap-replay-contracts";
import { lapWorkerJobs } from "@raceiq/lap-replay/server/lap-worker-jobs";
import { alignedLapSetToken, type AlignedLapSetInput, type AlignedLapSetResult } from "@raceiq/lap-replay/server/lap-job-tokens";
import { installWorkerPool, runWorkerJob } from "@raceiq/worker-pool/client";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { initServerGameAdapters } from "../../src/games/init";
import { lapRoutes } from "../../src/routes/laps/index";
import { createBackendWorkerPool } from "../../src/worker-pool/create";
import { multiplySlicedLaps } from "../support/session-capture/multiply-sliced-laps";
import { recordCapture, recordingFrames } from "../support/session-capture/record-capture";

const FIXTURE_DIRECTORY = "packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z";
const GAME_ID = "f1-2025";
const WORKER_COUNTS = [1, 4] as const;
const WARM_UP_LAPS = 24;
const CORNER: ComparedCorner = { label: "Benchmark corner", unit: "fraction", start: 0.4, end: 0.45 };
const WINDOW = { axis: "time", start: 30, end: 35 } as const;

export interface LapRangeConfig {
  readonly runs: number;
  readonly laps: number;
}

export interface LapRangeMeasurement {
  readonly path: "corner" | "replay window" | "zoom of 3 laps";
  readonly reading: "whole laps" | "slices";
  readonly workers: number;
  readonly samplesMs: number[];
}

export interface LapRangeReport {
  readonly recordedLaps: number;
  readonly packetsPerLap: number[];
  readonly measurements: LapRangeMeasurement[];
}

interface MeasuredPath {
  readonly path: LapRangeMeasurement["path"];
  read(lapIds: number[]): Promise<void>;
}

/** An index row of another format version makes the app load the lap whole, as it did before laps were sliced. */
async function useSlices(enabled: boolean, lapId: number): Promise<void> {
  await client.execute(`UPDATE lap_slice_indexes SET format_version = ${enabled ? "" : "-"}abs(format_version)`);
  if ((await getLapSliceSource(lapId) !== null) !== enabled) throw new Error("The lap slice index did not switch");
}

const ZOOMED_LAPS = 3;
const alignedLapSetJob = lapWorkerJobs.find(({ token }) => token.name === alignedLapSetToken.name) as WorkerJob<AlignedLapSetInput, AlignedLapSetResult>;

/** Requests as the server sends them after the comparison was opened, with its alignment index. */
async function zoomRequests(lapMetres: number, lapSets: readonly number[][]): Promise<Map<number, AlignedLapSetInput>> {
  const requests = new Map<number, AlignedLapSetInput>();
  for (const lapSet of lapSets) {
    const overview = { ids: lapSet.slice(0, ZOOMED_LAPS), step: 1, start: undefined, end: undefined, processing: [], trackLengthMeters: null } as never as AlignedLapSetInput;
    const built = await alignedLapSetJob.run(overview);
    if (!built.ok || !built.alignmentIndex) throw new Error("The laps could not be aligned");
    requests.set(lapSet[0]!, { ...overview, step: 0.1, start: lapMetres * 0.4, end: lapMetres * 0.4 + 300, alignmentIndex: built.alignmentIndex } as AlignedLapSetInput);
  }
  return requests;
}

async function measuredPaths(lapMetres: number, lapSets: readonly number[][]): Promise<MeasuredPath[]> {
  const zooms = await zoomRequests(lapMetres, lapSets);
  const { rows: [session] } = await client.execute("SELECT track_id FROM sessions LIMIT 1");
  const params = { gameId: GAME_ID, trackId: String(session!.track_id), corner: CORNER, speedUnit: "kmh", assumedLapMetres: lapMetres } as const;
  return [
    {
      path: "corner",
      read: async (lapIds) => {
        const outcomes = await runLapRangeJob(cornerPassJob, { lapIds, range: cornerPassRange(CORNER, lapMetres), params });
        const missing = outcomes.find((outcome) => !outcome.available);
        if (missing) throw new Error(`Corner of lap ${missing.lapId} was not read`);
      },
    },
    {
      path: "replay window",
      read: async (lapIds) => {
        const request: ReplayWindowRequest = { ids: lapIds, ...WINDOW };
        const response = await lapRoutes.request("/api/laps/replay-window", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request) });
        if (!response.ok) throw new Error(await response.text());
        const { laps } = await response.json() as ReplayWindowResponse;
        if (laps.length !== lapIds.length || laps.some((lap) => lap.status !== "ready" || lap.count === 0)) throw new Error("A lap is missing from the replay window");
      },
    },
    {
      path: "zoom of 3 laps",
      read: async ([firstLap]) => {
        const result = await runWorkerJob(alignedLapSetToken, zooms.get(firstLap!)!);
        if (!result.ok) throw new Error(result.error);
      },
    },
  ];
}

/** Each sample gets new workers, warmed on other laps, so no measured lap is in a cache. */
async function sample({ read }: MeasuredPath, workers: number, warmUp: number[], lapIds: number[]): Promise<number> {
  const pool = createBackendWorkerPool({ size: workers });
  installWorkerPool(pool);
  try {
    await read(warmUp);
    const started = performance.now();
    await read(lapIds);
    return performance.now() - started;
  } finally {
    installWorkerPool(null);
    await pool.close();
  }
}

async function measure({ runs, laps }: LapRangeConfig): Promise<LapRangeReport> {
  const capture = await recordCapture(GAME_ID, recordingFrames(GAME_ID, `${FIXTURE_DIRECTORY}/fixture.json`), { lapLimit: 3 });
  try {
    const slicingPool = createBackendWorkerPool({ size: 2 });
    installWorkerPool(slicingPool);
    try {
      await runUserCompressionNow();
    } finally {
      installWorkerPool(null);
      await slicingPool.close();
    }
    const recorded = capture.laps.map(({ lapId }) => lapId);
    const facts = await Promise.all(recorded.map(async (lapId) => {
      const source = await getLapSliceSource(lapId);
      if (!source) throw new Error(`Lap ${lapId} was not sliced`);
      return source.index.facts;
    }));
    const lapMetres = Math.max(...facts.map(({ firstDistance, lastDistance }) => lastDistance! - firstDistance!));
    const copies = await multiplySlicedLaps(capture, recorded, WARM_UP_LAPS + laps);
    const warmUp = copies.slice(0, WARM_UP_LAPS), measured = copies.slice(WARM_UP_LAPS);
    const paths = await measuredPaths(lapMetres, [warmUp, measured]);
    const measurements: LapRangeMeasurement[] = paths.flatMap(({ path }) => WORKER_COUNTS.flatMap((workers) =>
      (["whole laps", "slices"] as const).map((reading) => ({ path, reading, workers, samplesMs: [] }))));
    for (let run = 0; run < runs; run++) {
      for (const { path, reading, workers, samplesMs } of measurements) {
        await useSlices(reading === "slices", measured[0]!);
        samplesMs.push(await sample(paths.find((candidate) => candidate.path === path)!, workers, warmUp, measured));
      }
    }
    return { recordedLaps: recorded.length, packetsPerLap: facts.map(({ packetCount }) => packetCount), measurements };
  } finally {
    await capture.dispose();
  }
}

async function main(): Promise<void> {
  const directory = process.argv[2]!;
  const config = JSON.parse(process.argv[3]!) as LapRangeConfig;
  initGameAdapters();
  initServerGameAdapters();
  await initDb();
  await Bun.write(join(directory, "report.json"), JSON.stringify(await measure(config)));
}

if (import.meta.main) {
  try {
    await main();
    process.exit(0);
  } catch (error) {
    console.error(error);
    process.exit(1);
  }
}
