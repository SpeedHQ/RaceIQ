import { Effect } from "effect";
import type { AllTimeBestLap } from "@raceiq/backend-core/live-strategy/engineer-all-time-best";
import type { LiveLapSnapshot } from "@raceiq/backend-core/telemetry/pipeline-ports";
import type { GameId } from "@raceiq/shared/games/ids";
import { ENGINEER_LAP_QUERY_TIMEOUT_MS, type EngineerDynamics, type EngineerLapTrace, type EngineerToolResult } from "@raceiq/shared/racing/live/engineer-questions";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import { defineWorkerJob, type WorkerJobToken } from "@raceiq/worker-pool/job";

/** A lap from the recorder's snapshot, or a saved lap by id. */
export type EngineerLapSource =
  | {
    readonly kind: "live";
    readonly snapshot: LiveLapSnapshot;
    readonly trackId: string | null;
    readonly valid: boolean;
  }
  | { readonly kind: "saved"; readonly lapId: number };

export interface EngineerTraceQuery {
  readonly source: EngineerLapSource;
  /** One to four exact catalog names or search terms. */
  readonly channels: readonly string[];
  readonly section?: string;
}

export interface EngineerDynamicsQuery {
  readonly sources: readonly EngineerLapSource[];
  readonly section?: string;
}

export interface AllTimeBestQuery {
  readonly gameId: GameId;
  readonly carId: string;
  readonly trackId: string;
  readonly trackLengthM: number;
}

export const engineerTraceJob = defineWorkerJob<EngineerTraceQuery, EngineerToolResult<EngineerLapTrace>>("engineer-lap-trace", "engineer-query");
export const engineerDynamicsJob = defineWorkerJob<EngineerDynamicsQuery, EngineerToolResult<EngineerDynamics>>("engineer-car-dynamics", "engineer-query");
/** Not an engineer query: it may read several laps and must not hold up the question that started it. */
export const engineerAllTimeBestJob = defineWorkerJob<AllTimeBestQuery, AllTimeBestLap | null>("engineer-all-time-best", "lap-replay");

/** The deadline covers queueing and the pool's own retry, so an answer never waits longer than this. */
function runEngineerJob<Input, Data>(
  token: WorkerJobToken<Input, EngineerToolResult<Data>>,
  input: NoInfer<Input>,
  signal: AbortSignal | undefined,
): Promise<EngineerToolResult<Data>> {
  return Effect.runPromise(Effect.tryPromise((interrupted) =>
    runWorkerJob(token, input, { signal: signal ? AbortSignal.any([signal, interrupted]) : interrupted })).pipe(
    Effect.timeout(ENGINEER_LAP_QUERY_TIMEOUT_MS),
    Effect.catch(() => Effect.succeed<EngineerToolResult<Data>>({ status: "unavailable", reason: "The lap recording could not be read in time" })),
  ));
}

export const queryLapTrace = (query: EngineerTraceQuery, signal?: AbortSignal) => runEngineerJob(engineerTraceJob, query, signal);
export const queryCarDynamics = (query: EngineerDynamicsQuery, signal?: AbortSignal) => runEngineerJob(engineerDynamicsJob, query, signal);
export const queryAllTimeBestLap = (query: AllTimeBestQuery) => runWorkerJob(engineerAllTimeBestJob, query);
