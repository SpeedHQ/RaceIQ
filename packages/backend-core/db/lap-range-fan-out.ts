import { isMainThread } from "node:worker_threads";
import { Cause, Data, Effect, Exit } from "effect";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import { WORKER_JOB_TYPES } from "@raceiq/worker-pool/config";
import { WorkerJobError, defineWorkerJob, workerJobError, type WorkerJob } from "@raceiq/worker-pool/job";
import type { LapRange } from "./lap-range";
import { readLapRange, type LapRangeResult } from "./lap-range-queries";
import { cacheDelete, cacheGet } from "./telemetry-replay-storage";

export type LapOutcome<Value> =
  | { readonly lapId: number; readonly available: true; readonly value: Value }
  | { readonly lapId: number; readonly available: false; readonly code: LapUnavailableCode; readonly reason: string };

/** `failed`: the lap was read, but the job threw or its worker died. */
type LapUnavailableCode = "not-found" | "no-telemetry" | "unreadable" | "failed";

export interface LapRangeBatch<Params> {
  readonly lapIds: readonly number[];
  readonly range: LapRange;
  readonly params: Params;
}

// fallow-ignore-next-line unused-type -- declaration emit names this type in the inferred type of cornerPassJob and replayWindowJob in other packages
export type LapRangeJob<Params, Value> = WorkerJob<LapRangeBatch<Params>, LapOutcome<Value>[]>;

interface LapRangeExtractor<Params, Value> {
  /** Throw to report the lap as unavailable; `read` gives another range of the same lap. */
  (lap: LapRangeResult, params: Params, read: (range: LapRange) => Promise<LapRangeResult>): Value | Promise<Value>;
}

const CHUNKS_PER_WORKER = 3;

class LapUnavailable extends Data.TaggedError("LapUnavailable")<{ readonly code: LapUnavailableCode; readonly message: string }> {}

async function readUsableRange(lapId: number, range: LapRange): Promise<LapRangeResult> {
  const lap = await readLapRange(lapId, range).catch((error: unknown) => {
    throw new LapUnavailable({ code: "unreadable", message: error instanceof Error ? error.message : String(error) });
  });
  if (!lap) throw new LapUnavailable({ code: "not-found", message: "Lap not found" });
  if (lap.lap.parseError) throw new LapUnavailable({ code: "unreadable", message: lap.lap.parseError });
  if (lap.facts.packetCount === 0) throw new LapUnavailable({ code: "no-telemetry", message: "Lap has no telemetry data" });
  return lap;
}

/** Define a job that turns the same range of each lap into one small value. Register it with the pool's jobs. */
export function defineLapRangeJob<Params, Value>(
  name: string,
  extract: LapRangeExtractor<Params, Value>,
  { type = "lap-range", transferValue }: { type?: "lap-range" | "replay-window"; transferValue?: (value: Value) => ArrayBuffer[] } = {},
): LapRangeJob<Params, Value> {
  return {
    token: defineWorkerJob(name, type),
    prepareLap: true,
    async run({ lapIds, range, params }) {
      const outcomes: LapOutcome<Value>[] = [];
      for (const lapId of lapIds) {
        const wasCached = cacheGet(lapId) !== undefined;
        try {
          const read = (wanted: LapRange) => readUsableRange(lapId, wanted);
          outcomes.push({ lapId, available: true, value: await extract(await read(range), params, read) });
        } catch (error) {
          outcomes.push({ lapId, available: false, code: error instanceof LapUnavailable ? error.code : "failed", reason: error instanceof Error ? error.message : String(error) });
        } finally {
          // A lap without slices is decoded whole; a worker must not keep a batch of those.
          if (!wasCached && cacheGet(lapId)) cacheDelete(lapId);
        }
      }
      return outcomes;
    },
    ...(transferValue && {
      transfer: (outcomes: LapOutcome<Value>[]) => outcomes.flatMap((outcome) => (outcome.available ? transferValue(outcome.value) : [])),
    }),
  };
}

/**
 * Run a job over many laps on the worker pool, in request order. A lap that cannot be read is reported as
 * unavailable. Aborting drops queued work and rejects with a `cancelled` WorkerJobError.
 */
export async function runLapRangeJob<Params, Value>(
  job: LapRangeJob<Params, Value>,
  { lapIds, range, params, signal }: LapRangeBatch<Params> & { readonly signal?: AbortSignal },
): Promise<LapOutcome<Value>[]> {
  const cancelled = () => workerJobError(job.token, "cancelled", "was cancelled");

  // A pool worker cannot reach the pool, and waiting there for other workers could deadlock it.
  if (!isMainThread) {
    const outcomes: LapOutcome<Value>[] = [];
    for (const lapId of lapIds) {
      if (signal?.aborted) throw cancelled();
      outcomes.push(...(await job.run({ lapIds: [lapId], range, params })));
    }
    return outcomes;
  }

  const runChunk = (ids: readonly number[]): Effect.Effect<LapOutcome<Value>[], WorkerJobError> =>
    Effect.tryPromise({
      try: (interrupted) => runWorkerJob(job.token, { lapIds: ids, range, params }, { signal: interrupted, units: ids.length }),
      catch: (error) => (error instanceof WorkerJobError ? error : workerJobError(job.token, "worker-failed", String(error))),
    }).pipe(
      Effect.matchEffect({
        onSuccess: Effect.succeed,
        onFailure: (error) => {
          if (error.reason !== "worker-failed") return Effect.fail(error);
          if (ids.length === 1) return Effect.succeed<LapOutcome<Value>[]>([{ lapId: ids[0]!, available: false, code: "failed", reason: error.message }]);
          // One lap that kills its worker must not take the rest of its chunk with it.
          return runChunks(ids.map((id) => [id]));
        },
      }),
    );
  const runChunks = (chunks: readonly (readonly number[])[]) =>
    Effect.forEach(chunks, runChunk, { concurrency: "unbounded" }).pipe(Effect.map((outcomes) => outcomes.flat()));

  const chunkSize = Math.ceil(lapIds.length / (WORKER_JOB_TYPES[job.token.type].max * CHUNKS_PER_WORKER));
  const chunks = Array.from({ length: chunkSize && Math.ceil(lapIds.length / chunkSize) }, (_, index) => lapIds.slice(index * chunkSize, (index + 1) * chunkSize));
  const exit = await Effect.runPromiseExit(runChunks(chunks), { signal });
  if (Exit.isSuccess(exit)) return exit.value;
  throw signal?.aborted ? cancelled() : Cause.squash(exit.cause);
}
