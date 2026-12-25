import { summariseLapStyle } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import { getLapsByIds, type LapWithTelemetry } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete, cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { analyzeLap } from "@raceiq/backend-core/lap-analysis/metrics-store";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { driverLapsJob, type DriverLapRequest, type DriverLapResult, type DriverLapWork } from "./lap-job";

/** Minimum decoded frames for a lap to be worth reducing into profile inputs. */
const MIN_TELEMETRY_FRAMES = 30;

async function summarize(lap: LapWithTelemetry, work: DriverLapWork["work"]): Promise<DriverLapResult> {
  const frameCount = lap.telemetry.length;
  const parseError = lap.parseError ?? null;
  if (parseError || frameCount < MIN_TELEMETRY_FRAMES) return { lapId: lap.id, frameCount, parseError, style: null, analysis: null };
  return {
    lapId: lap.id,
    frameCount,
    parseError,
    style: summariseLapStyle(lap.telemetry, lap.gameId),
    analysis: work === "style" ? null : await analyzeLap(lap, work === "metrics"),
  };
}

async function processLaps({ laps }: DriverLapRequest): Promise<DriverLapResult[]> {
  const workById = new Map(laps.map(({ lapId, work }) => [lapId, work]));
  const uncached = [...workById.keys()].filter((lapId) => !cacheGet(lapId));
  try {
    const loaded = await getLapsByIds([...workById.keys()], {
      cacheTelemetry: false,
      processingByLapId: new Map(laps.map(({ lapId }) => [lapId, { state: "ready", stage: null, error: null }])),
    });
    const results: DriverLapResult[] = [];
    for (const lap of loaded) results.push(await summarize(lap, workById.get(lap.id)!));
    return results;
  } finally {
    // The single-lap decode fallback caches telemetry even with `cacheTelemetry: false`.
    for (const lapId of uncached) cacheDelete(lapId);
  }
}

export const driverLapsWorkerJob: WorkerJob<DriverLapRequest, DriverLapResult[]> = {
  token: driverLapsJob,
  prepareLap: true,
  run: processLaps,
};
