import { Cause, Effect, Exit } from "effect";
import type { LapStyleSummary } from "@raceiq/analysis-core/racing/analysis/laps/driving-style";
import { getCachedLapInsightsBatch, getOrAnalyzeLapInsights } from "@raceiq/backend-core/lap-analysis/metrics-store";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { getLapMetaForProfileScope } from "@raceiq/backend-core/db/lap-read-queries";
import { buildDriverFingerprint, emptyFingerprint, type DriverFingerprint, type ProfileScope } from "./fingerprint";
import { buildDriverTrend, DRIVER_TREND_WINDOW_LAPS } from "@raceiq/backend-core/driver-profile/trend";
import { WORKER_JOB_TYPES, workerPoolLimits, workerPoolSize } from "@raceiq/worker-pool/config";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import { driverLapsJob, type DriverLapRequest, type DriverLapResult, type DriverLapWork } from "./lap-job";
import { readLapCaptures } from "../lap-captures";
import { getCachedLapStyle, watchLapStyles } from "./lap-style-cache";

export interface DriverLapRunner {
  /** Most requests one profile submits at once. */
  readonly concurrency: number;
  run(request: DriverLapRequest, signal: AbortSignal): Promise<DriverLapResult[]>;
}

const poolLimits = workerPoolLimits(workerPoolSize(process.env.RACEIQ_WORKER_POOL_SIZE, () => {}), WORKER_JOB_TYPES);

export const pooledDriverLaps: DriverLapRunner = {
  concurrency: Math.min(poolLimits.perType(driverLapsJob.type), poolLimits.background),
  run: (request, signal) => runWorkerJob(driverLapsJob, request, { signal, units: request.laps.length }),
};

interface LoadDriverProfileOptions {
  gameId: GameId;
  computeMissingInsights?: boolean;
  lapRunner?: DriverLapRunner;
}

interface ProfileLapData {
  /** Null marks a lap without usable telemetry; laps deleted before loading have no entry. */
  styles: Map<number, LapStyleSummary | null>;
  insights: Map<number, LapInsight[]>;
}

async function processLapGroup(
  lapIds: readonly number[],
  computeMissingInsights: boolean,
  { styles, insights }: ProfileLapData,
  processLaps: (laps: DriverLapWork[]) => Promise<DriverLapResult[]>,
): Promise<void> {
  const withoutStyle = () => lapIds.filter((id) => !styles.has(id));
  const missingInsights = computeMissingInsights ? lapIds.filter((id) => !insights.has(id)) : [];
  if (missingInsights.length > 0) {
    const analyzed = await getOrAnalyzeLapInsights(missingInsights, async (requests) => {
      const scanned = new Set(requests.map(({ lapId }) => lapId));
      const results = await processLaps([
        ...requests.map(({ lapId, includeMetrics }): DriverLapWork => ({ lapId, work: includeMetrics ? "metrics" : "insights" })),
        ...withoutStyle().filter((id) => !scanned.has(id)).map((lapId): DriverLapWork => ({ lapId, work: "style" })),
      ]);
      return new Map(results.flatMap(({ lapId, analysis }) => analysis ? [[lapId, analysis] as const] : []));
    });
    for (const [lapId, lapInsights] of analyzed) insights.set(lapId, lapInsights);
  }
  const remaining = withoutStyle();
  if (remaining.length > 0) await processLaps(remaining.map((lapId) => ({ lapId, work: "style" })));
}

function groupUncachedLaps(
  lapIds: readonly number[],
  captures: Awaited<ReturnType<typeof readLapCaptures>>,
  { styles, insights }: ProfileLapData,
  computeMissingInsights: boolean,
): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const id of lapIds) {
    const capture = captures.get(id);
    if (!capture) continue;
    const cached = capture.identity ? getCachedLapStyle(id, capture.identity) : undefined;
    if (cached) {
      styles.set(id, cached.style);
      if (!cached.style || !computeMissingInsights || insights.has(id)) continue;
    }
    const group = groups.get(capture.group);
    if (group) group.push(id);
    else groups.set(capture.group, [id]);
  }
  return groups;
}

async function loadProfileLaps(lapIds: readonly number[], computeMissingInsights: boolean, lapRunner: DriverLapRunner): Promise<ProfileLapData> {
  const watch = watchLapStyles(lapIds);
  try {
    const captures = await readLapCaptures(lapIds);
    const data: ProfileLapData = { styles: new Map(), insights: await getCachedLapInsightsBatch([...lapIds]) };
    const groups = groupUncachedLaps(lapIds, captures, data, computeMissingInsights);

    const processLaps = async (laps: DriverLapWork[], signal: AbortSignal) => {
      const results = await lapRunner.run({ laps }, signal);
      for (const { lapId } of laps) data.styles.set(lapId, null);
      for (const { lapId, style, frameCount, parseError } of results) {
        data.styles.set(lapId, style);
        const identity = captures.get(lapId)?.identity;
        if (identity && !parseError && frameCount > 0) watch.store(lapId, identity, style);
      }
      return results;
    };
    // Bounded so a profile holds the per-lap work locks only for laps a worker can take, not for the whole window.
    const exit = await Effect.runPromiseExit(Effect.forEach(groups.values(), (group) => Effect.tryPromise({
      try: (signal) => processLapGroup(group, computeMissingInsights, data, (laps) => processLaps(laps, signal)),
      catch: (cause) => cause,
    }), { concurrency: lapRunner.concurrency, discard: true }));
    if (Exit.isFailure(exit)) throw Cause.squash(exit.cause);
    return data;
  } finally {
    watch.end();
  }
}

/** Load and reduce all driver laps for one selected game to a global fingerprint. */
export async function loadDriverProfile({ gameId, computeMissingInsights = false, lapRunner = pooledDriverLaps }: LoadDriverProfileOptions): Promise<DriverFingerprint> {
  const scope: ProfileScope = { kind: "global", gameId, carId: null, trackId: null };
  const pool = await getLapMetaForProfileScope(gameId);
  const trend = buildDriverTrend(pool);
  if (pool.length === 0) {
    return emptyFingerprint(scope, { candidates: 0 }, ["No laps recorded for this scope."], trend);
  }

  const selected = pool.slice(0, DRIVER_TREND_WINDOW_LAPS);
  const { styles, insights } = await loadProfileLaps(selected.map((lap) => lap.id), computeMissingInsights, lapRunner);

  const laps: LapMeta[] = [];
  const perLapInsights: LapInsight[][] = [];
  const perLapStyle: LapStyleSummary[] = [];
  let droppedNoTelemetry = 0;
  for (const lap of selected) {
    const style = styles.get(lap.id);
    if (!style) {
      droppedNoTelemetry++;
      continue;
    }
    laps.push(lap);
    perLapInsights.push(insights.get(lap.id) ?? []);
    perLapStyle.push(style);
  }

  return buildDriverFingerprint({
    scope,
    laps,
    perLapInsights,
    perLapStyle,
    trend,
    pool: { candidates: pool.length, droppedNoTelemetry },
  });
}
