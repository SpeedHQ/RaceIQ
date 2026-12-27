import { workerData } from "node:worker_threads";
import { onLapCacheInvalidated } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { defineWorkerJob, type AnyWorkerJob, type WorkerJob } from "@raceiq/worker-pool/job";

export const echo = defineWorkerJob<string, string>("echo", "line-spread");
export const exitOnFirstWorkers = defineWorkerJob<number, number>("exit-on-first-workers", "ai-coaching");
export const hang = defineWorkerJob<null, null>("hang", "lap-evidence");
export const throwing = defineWorkerJob<string, never>("throwing", "scene-asset");
export const uncloneable = defineWorkerJob<null, () => void>("uncloneable", "scene-asset");
export const doubled = defineWorkerJob<Uint8Array<ArrayBuffer>, { values: Uint8Array<ArrayBuffer> }>("doubled", "scene-asset");
export const nextInvalidation = defineWorkerJob<null, number>("next-invalidation", "lap-replay");
export const nextRetirement = defineWorkerJob<null, string>("next-retirement", "scene-asset");

/** How many workers the pool had created when it created this one, counting this one. */
const workerNumber = (workerData as { workerNumber: number } | null)?.workerNumber ?? 0;
const invalidated = Promise.withResolvers<number>();
const retired = Promise.withResolvers<string>();
onLapCacheInvalidated(invalidated.resolve);

export const testJobs: readonly AnyWorkerJob[] = [
  { token: echo, prepareLap: false, run: (input) => input } satisfies WorkerJob<string, string>,
  {
    token: exitOnFirstWorkers,
    prepareLap: false,
    run: (workers) => workerNumber <= workers ? process.exit(1) : workerNumber,
  } satisfies WorkerJob<number, number>,
  { token: hang, prepareLap: false, run: () => new Promise<null>(() => {}) } satisfies WorkerJob<null, null>,
  { token: throwing, prepareLap: false, run: (input) => { throw new Error(input); } } satisfies WorkerJob<string, never>,
  { token: uncloneable, prepareLap: false, run: () => () => {} } satisfies WorkerJob<null, () => void>,
  {
    token: doubled,
    prepareLap: false,
    run: (input) => ({ values: input.map((value) => value * 2) }),
    transfer: ({ values }) => [values.buffer],
  } satisfies WorkerJob<Uint8Array<ArrayBuffer>, { values: Uint8Array<ArrayBuffer> }>,
  { token: nextInvalidation, prepareLap: false, run: () => invalidated.promise } satisfies WorkerJob<null, number>,
  { token: nextRetirement, prepareLap: false, run: () => retired.promise, retire: () => retired.resolve("retired") } satisfies WorkerJob<null, string>,
];
