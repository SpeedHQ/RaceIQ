/** Representative lap and derived setup-engineer context for an experiment. */
import { Effect } from "effect";
import { formatCauseReport } from "@raceiq/assistant/ai/cause-report";
import { loadLapCauses } from "../ai/lap-causes";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { resolveLapCorners } from "../tracks/corner-resolution";
import { getLapsForExperiment } from "@raceiq/backend-core/db/experiment-lap-queries";
import { telemetryToSymptoms, type TuneSymptoms } from "@raceiq/backend-core/ai/tune-symptoms";
import { telemetryToTrackConditions, type TrackConditions } from "@raceiq/backend-core/ai/track-conditions";
import { MIN_TELEMETRY_FRAMES } from "@raceiq/experiments/lap-policy";
import { percentileSorted } from "@raceiq/analysis-core/racing/laps/percentile";
import { medianSorted } from "@raceiq/experiments/statistics";

type RepresentativeLap = LapMeta & {
  telemetry: TelemetryPacket[];
  parseError?: string;
};

/**
 * Select the fastest eligible lap, excluding user exclusions and statistical
 * outliers before telemetry availability is considered.
 */
async function selectRepresentativeLap(
  experimentId: number,
  opts?: { lapIds?: readonly number[] },
): Promise<LapMeta | null> {
  const allowed = opts?.lapIds == null ? null : new Set(opts.lapIds);
  const sessionLaps = await getLapsForExperiment(experimentId);
  const candidates = sessionLaps.filter((lap) =>
    (!allowed || allowed.has(lap.id))
    && lap.isValid === true
    && lap.lapTime > 0
    && lap.experimentExcluded !== true
  );
  const times = candidates.map((lap) => lap.lapTime).sort((a, b) => a - b);
  const bestTime = times[0] ?? 0;
  const iqr = percentileSorted(times, 0.75) - percentileSorted(times, 0.25);
  const threshold = Math.max(medianSorted(times) + 1.5 * iqr, bestTime * 1.02);
  return candidates
    .filter((lap) => times.length <= 1 || lap.lapTime <= threshold)
    .sort((a, b) => a.lapTime - b.lapTime)[0] ?? null;
}

export async function loadRepresentativeLap(
  experimentId: number,
  opts?: { lapIds?: readonly number[] },
): Promise<RepresentativeLap | null> {
  const best = await selectRepresentativeLap(experimentId, opts);
  if (!best) return null;

  const lap = await getLapById(best.id);
  if (!lap || lap.telemetry.length < MIN_TELEMETRY_FRAMES) return null;
  return lap;
}

/** Deterministic symptom report for the experiment's representative lap. */
export async function computeSessionSymptoms(
  experimentId: number,
  opts?: { lapIds?: readonly number[] },
): Promise<TuneSymptoms | null> {
  const lap = await loadRepresentativeLap(experimentId, opts);
  if (!lap) return null;
  const corners = await resolveLapCorners(lap.trackId, lap.gameId, lap.telemetry);
  return telemetryToSymptoms(lap.telemetry, corners);
}

/** Competing causes for the symptoms of the representative lap; null when there are none or the analysis fails. */
export async function representativeLapCauseReport(
  experimentId: number,
  opts?: { lapIds?: readonly number[]; signal?: AbortSignal },
): Promise<string | null> {
  const lap = await selectRepresentativeLap(experimentId, opts);
  if (!lap) return null;
  const causes = await Effect.runPromise(loadLapCauses(lap.id).pipe(Effect.catch((cause) => Effect.sync(() => {
    console.error("[LapCauses]", cause);
    return null;
  }))), { signal: opts?.signal });
  return causes && formatCauseReport(causes);
}

/** Deterministic weather/track-surface context for the representative lap. */
export async function computeSessionTrackConditions(
  experimentId: number,
  opts?: { lapIds?: readonly number[] },
): Promise<TrackConditions | null> {
  const lap = await loadRepresentativeLap(experimentId, opts);
  if (!lap) return null;
  return telemetryToTrackConditions(lap.telemetry);
}
