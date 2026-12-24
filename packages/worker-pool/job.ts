import { Data } from "effect";
import type { WorkerJobType } from "./config";

/** Names a job without importing its implementation. Plain data, so it can cross a thread boundary. */
export interface WorkerJobToken<Input, Result> {
  readonly name: string;
  readonly type: WorkerJobType;
  /** Compile-time only; never set. */
  readonly types?: { readonly input: Input; readonly result: Result };
}

/** `Input` and `Result` cross a thread boundary: both must be structured-cloneable. */
export interface WorkerJob<Input, Result> {
  readonly token: WorkerJobToken<Input, Result>;
  /** Refresh discovered cars and tracks before the job runs. */
  readonly prepareLap: boolean;
  run(input: Input): Result | Promise<Result>;
  /** Buffers of `result` to move to the caller instead of copying them. */
  transfer?(result: Result): ArrayBuffer[];
  /** Release installed-content handles kept between jobs; called when an installation is retired. */
  retire?(): void;
}

export type AnyWorkerJob = WorkerJob<unknown, unknown>;

export interface WorkerJobOutput<Result> {
  readonly result: Result;
  /** The buffers inside `result` that were transferred; a relay passes them on as its own transfer list. */
  readonly buffers: ArrayBuffer[];
}

export interface WorkerJobOptions {
  /** Drops the job while it is queued. A running job finishes and its result is discarded. */
  readonly signal?: AbortSignal;
  /** Scales the timeout, for example by the number of laps. */
  readonly units?: number;
  /** Buffers of the input to move to the worker. The job cannot be retried or rerun once they have left this thread. */
  readonly transfer?: readonly ArrayBuffer[];
}

export interface WorkerJobRunner {
  run<Input, Result>(token: WorkerJobToken<Input, Result>, input: NoInfer<Input>, options?: WorkerJobOptions): Promise<WorkerJobOutput<Result>>;
  /** Makes every worker, including busy ones, release its installed-content handles. */
  retireArchives(): void;
}

export class WorkerJobError extends Data.TaggedError("WorkerJobError")<{
  readonly jobType: WorkerJobType;
  readonly jobName: string;
  readonly reason: "worker-failed" | "pool-closed" | "cancelled" | "recording";
  readonly message: string;
  readonly cause?: unknown;
}> {}

export function defineWorkerJob<Input, Result>(name: string, type: WorkerJobType): WorkerJobToken<Input, Result> {
  return { name, type };
}

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function workerJobError({ name, type }: WorkerJobToken<unknown, unknown>, reason: WorkerJobError["reason"], detail: string, cause?: unknown): WorkerJobError {
  return new WorkerJobError({ jobType: type, jobName: name, reason, message: `Worker job ${name} (${type}) ${detail}`, cause });
}
