import { onLapCacheInvalidated } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { trackCornersRevision } from "@raceiq/backend-core/db/track-queries";
import { trackSegmentsRevision } from "@raceiq/shared/racing/tracks/storage/meta";
import { runWorkerJob } from "@raceiq/worker-pool/client";
import type { WorkerJobToken } from "@raceiq/worker-pool/job";
import { readLapCaptures } from "../lap-captures";

const MAX_RESULTS = 128;

interface CachedResult {
  readonly lapIds: ReadonlySet<number>;
  readonly result: unknown;
}

interface PendingResult {
  readonly lapIds: ReadonlySet<number>;
  current: boolean;
}

interface CachedJobOptions<Result> {
  /** Every lap the result depends on; a change to one drops the result. */
  readonly lapIds: readonly number[];
  /** False when a lap could not be read, since a later attempt may succeed. */
  keep(result: Result): boolean;
  readonly signal?: AbortSignal;
}

const results = new Map<string, CachedResult>();
const pending = new Set<PendingResult>();

onLapCacheInvalidated((lapId) => {
  for (const [key, { lapIds }] of results) if (lapIds.has(lapId)) results.delete(key);
  for (const entry of pending) if (entry.lapIds.has(lapId)) entry.current = false;
});

/** Null when a lap is missing or its recording cannot be read. */
async function resultKey(job: string, input: unknown, lapIds: ReadonlySet<number>): Promise<string | null> {
  const captures = await readLapCaptures([...lapIds]);
  const identities = [...lapIds].map((lapId) => captures.get(lapId)?.identity);
  if (identities.some((identity) => !identity)) return null;
  return JSON.stringify([job, trackSegmentsRevision(), trackCornersRevision(), identities, input]);
}

/** Answers from an earlier result when nothing it depends on has changed, otherwise runs the job on the worker pool. Callers share the result and must not modify it. */
export async function runCachedLapJob<Input, Result>(token: WorkerJobToken<Input, Result>, input: NoInfer<Input>, { lapIds, keep, signal }: CachedJobOptions<NoInfer<Result>>): Promise<Result> {
  const entry: PendingResult = { lapIds: new Set(lapIds), current: true };
  pending.add(entry);
  try {
    const key = await resultKey(token.name, input, entry.lapIds);
    const cached = key === null ? undefined : results.get(key);
    if (key !== null && cached) {
      results.delete(key);
      results.set(key, cached);
      return cached.result as Result;
    }
    const result = await runWorkerJob(token, input, { signal, units: lapIds.length });
    if (key !== null && keep(result) && key === await resultKey(token.name, input, entry.lapIds) && entry.current) {
      results.set(key, { lapIds: entry.lapIds, result });
      if (results.size > MAX_RESULTS) results.delete(results.keys().next().value!);
    }
    return result;
  } finally {
    pending.delete(entry);
  }
}
