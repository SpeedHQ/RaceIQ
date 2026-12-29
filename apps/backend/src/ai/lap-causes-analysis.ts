import { causeIntentLookup } from "@raceiq/assistant/ai/cause-intents";
import type { StintLap } from "@raceiq/backend-core/ai/tune-cause-evidence";
import { buildCauseTrees } from "@raceiq/backend-core/ai/tune-causes";
import { telemetryToSymptoms } from "@raceiq/backend-core/ai/tune-symptoms";
import { getLapsByIds, type LapWithTelemetry } from "@raceiq/backend-core/db/lap-read-queries";
import { cacheDelete, cacheGet } from "@raceiq/backend-core/db/telemetry-replay-storage";
import type { Corner } from "@raceiq/backend-core/lap-analysis/corners";
import type { WorkerJob } from "@raceiq/worker-pool/job";
import { MIN_TELEMETRY_FRAMES } from "@raceiq/experiments/lap-policy";
import { resolveLapCorners } from "../tracks/corner-resolution";
import { lapCauses, type LapCausesInput, type LapCausesResult } from "./lap-causes-job";

function readableLap(laps: readonly LapWithTelemetry[], lapId: number): LapWithTelemetry | null {
  const lap = laps.find(({ id }) => id === lapId);
  return lap && !lap.parseError && lap.telemetry.length >= MIN_TELEMETRY_FRAMES ? lap : null;
}

function stintLap({ id, telemetry }: LapWithTelemetry, corners: readonly Corner[]): StintLap {
  return { lapId: id, packets: telemetry, symptoms: telemetryToSymptoms(telemetry, corners) };
}

async function analyzeLapCauses({ lapId, stint }: LapCausesInput): Promise<LapCausesResult> {
  const { compared } = stint;
  const lapIds = [...new Set(compared ? [lapId, compared.earlyId, compared.lateId] : [lapId])];
  const uncached = lapIds.filter((id) => !cacheGet(id));
  try {
    const laps = await getLapsByIds(lapIds, { cacheTelemetry: false });
    const allDecoded = lapIds.every((id) => readableLap(laps, id));
    const lap = readableLap(laps, lapId);
    if (!lap) return { causes: { available: false, reason: "not-enough-telemetry" }, allDecoded };
    const corners = await resolveLapCorners(lap.trackId, lap.gameId, lap.telemetry);
    const { symptoms } = stintLap(lap, corners);
    const early = compared && readableLap(laps, compared.earlyId);
    const late = compared && readableLap(laps, compared.lateId);
    const { trees, unmeasurable } = buildCauseTrees({
      gameId: lap.gameId, carModel: lap.carId, lapId, packets: lap.telemetry, corners, symptoms,
      stint: early && late ? { early: stintLap(early, corners), late: stintLap(late, corners) } : null,
    }, causeIntentLookup(symptoms, lap.gameId, lap.carId));
    return { causes: { available: true, gameId: lap.gameId, lapId, stintLapIds: [...stint.lapIds], trees, unmeasurable }, allDecoded };
  } finally {
    for (const id of uncached) cacheDelete(id);
  }
}

export const lapCausesJob: WorkerJob<LapCausesInput, LapCausesResult> = {
  token: lapCauses,
  prepareLap: true,
  run: analyzeLapCauses,
};
