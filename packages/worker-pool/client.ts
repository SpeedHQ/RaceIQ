import { errorMessage, workerJobError, type AnyWorkerJob, type WorkerJobOptions, type WorkerJobOutput, type WorkerJobRunner, type WorkerJobToken } from "./job";

let installed: WorkerJobRunner | null = null;
let inline: WorkerJobRunner | null = null;

/** Installs the pool, or a relay to it, that this thread submits jobs to. */
export function installWorkerPool(pool: WorkerJobRunner | null): void {
  installed = pool;
}

function inlineRunner(jobs: readonly AnyWorkerJob[]): WorkerJobRunner {
  return {
    async run<Input, Result>(token: WorkerJobToken<Input, Result>, input: Input): Promise<WorkerJobOutput<Result>> {
      const job = jobs.find((candidate) => candidate.token.name === token.name);
      if (!job) throw workerJobError(token, "worker-failed", "has no inline implementation");
      try {
        const result = await job.run(input);
        return { result: result as Result, buffers: job.transfer?.(result) ?? [] };
      } catch (cause) {
        throw workerJobError(token, "worker-failed", `failed: ${errorMessage(cause)}`, cause);
      }
    },
    retireArchives() {
      for (const job of jobs) job.retire?.();
    },
  };
}

/** Test seam: run the given jobs on the calling thread, so tests can use its telemetry cache. `null` restores the pool. */
export function runWorkerJobsInline(jobs: readonly AnyWorkerJob[] | null): void {
  inline = jobs && inlineRunner(jobs);
}

/** Like `runWorkerJob`, but also returns the transferred buffers so that a relay can move them onward. */
export function runWorkerJobWithBuffers<Input, Result>(token: WorkerJobToken<Input, Result>, input: NoInfer<Input>, options?: WorkerJobOptions): Promise<WorkerJobOutput<Result>> {
  const runner = inline ?? installed;
  return runner ? runner.run(token, input, options) : Promise.reject(workerJobError(token, "pool-closed", "was not started: no worker pool is installed"));
}

export async function runWorkerJob<Input, Result>(token: WorkerJobToken<Input, Result>, input: NoInfer<Input>, options?: WorkerJobOptions): Promise<Result> {
  return (await runWorkerJobWithBuffers(token, input, options)).result;
}

export function retireWorkerArchives(): void {
  (inline ?? installed)?.retireArchives();
}
