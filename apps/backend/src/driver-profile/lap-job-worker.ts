import { summariseLapStyle } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import type { LapWithTelemetry } from "@raceiq/backend-core/db/lap-read-queries";
import { analyzeLap } from "@raceiq/backend-core/lap-analysis/metrics-store";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { MIN_TELEMETRY_FRAMES, withDecodedLaps } from "./decode-laps";
import { driverLapsJob, type DriverLapRequest, type DriverLapResult, type DriverLapWork } from "./lap-job";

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

function processLaps({ laps }: DriverLapRequest): Promise<DriverLapResult[]> {
  const workById = new Map(laps.map(({ lapId, work }) => [lapId, work]));
  return withDecodedLaps([...workById.keys()], async (loaded) => {
    const results: DriverLapResult[] = [];
    for (const lap of loaded) results.push(await summarize(lap, workById.get(lap.id)!));
    return results;
  });
}

export const driverLapsWorkerJob: WorkerJob<DriverLapRequest, DriverLapResult[]> = {
  token: driverLapsJob,
  prepareLap: true,
  run: processLaps,
};
