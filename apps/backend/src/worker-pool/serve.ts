import type { MessagePort } from "node:worker_threads";
import { Effect } from "effect";
import { cacheDelete } from "@raceiq/backend-core/db/telemetry-replay-storage";
import { errorMessage, type AnyWorkerJob } from "@raceiq/worker-pool/job";
import type { WorkerMessage, WorkerReply } from "@raceiq/worker-pool/protocol";
import { closeDb } from "@raceiq/db";

interface WorkerJobHost {
  readonly port: MessagePort;
  readonly jobs: readonly AnyWorkerJob[];
  /** Settles once the worker's database connection is configured. */
  readonly ready: Promise<void>;
  prepareLap(): Promise<void>;
}

export function serveWorkerJobs({ port, jobs, ready, prepareLap }: WorkerJobHost): void {
  const jobsByName = new Map(jobs.map((job) => [job.token.name, job]));

  async function runJob(name: string, input: unknown): Promise<void> {
    await ready;
    const job = jobsByName.get(name);
    if (!job) throw new Error(`Unknown worker job ${name}`);
    if (job.prepareLap) await prepareLap();
    const result = await job.run(input);
    const buffers = job.transfer?.(result) ?? [];
    port.postMessage({ result, buffers } satisfies WorkerReply, buffers);
  }

  port.on("message", (message: WorkerMessage) => {
    if ("close" in message) {
      closeDb();
      port.close();
    } else if ("invalidate" in message) {
      cacheDelete(message.invalidate);
    } else if ("retire" in message) {
      for (const job of jobs) job.retire?.();
    } else {
      void Effect.runPromise(Effect.tryPromise({ try: () => runJob(message.job, message.input), catch: errorMessage }).pipe(
        Effect.match({
          onSuccess: () => {},
          onFailure: (error) => port.postMessage({ error } satisfies WorkerReply),
        }),
      ));
    }
  });
}
