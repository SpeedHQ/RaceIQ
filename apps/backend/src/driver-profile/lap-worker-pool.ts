import { availableParallelism } from "node:os";
import { Worker, type WorkerOptions } from "node:worker_threads";
import { Cause, Data, Effect, Exit } from "effect";
import { isSessionActive } from "@raceiq/backend-core/session-capture/session-activity";
import { IS_COMPILED } from "@raceiq/runtime-config/paths";
import { trackSegmentsRevision } from "@raceiq/shared/racing/tracks/storage/meta";
import type { DriverLapRequest, DriverLapResult, DriverLapWorkerMessage, DriverLapWorkerReply } from "./lap-worker-protocol";

const LAP_TIMEOUT_MS = 120_000;
const IDLE_SHUTDOWN_MS = 30_000;
const WORKER_EXIT_GRACE_MS = 2_000;

export class DriverLapError extends Data.TaggedError("DriverLapError")<{
  readonly lapIds: readonly number[];
  readonly reason: "worker-failed" | "pool-closed" | "cancelled";
  readonly message: string;
  readonly cause?: unknown;
}> {}

class LapAttemptFailed extends Data.TaggedError("LapAttemptFailed")<{ readonly message: string; readonly cause?: unknown }> {}

interface LapWorker {
  readonly worker: Worker;
  readonly exited: Promise<void>;
  /** Track segments the worker may have loaded; it never sees later edits. */
  readonly segmentsRevision: number;
  failure: Error | null;
  pending: PromiseWithResolvers<DriverLapWorkerReply> | null;
  stopping: Promise<void> | null;
}

interface LapJob extends PromiseWithResolvers<DriverLapResult[]> {
  readonly request: DriverLapRequest;
}

export interface DriverLapPool {
  /** Most requests processed at once while nothing is being recorded; each runs its laps one by one. */
  readonly size: number;
  workerCount(): number;
  /** Aborting drops the request only while it is queued; one already on a worker finishes. */
  run(request: DriverLapRequest, signal?: AbortSignal): Promise<DriverLapResult[]>;
  close(): Promise<void>;
}

interface DriverLapPoolOptions {
  size?: number;
  lapTimeoutMs?: number;
  idleShutdownMs?: number;
  isRecording?: () => boolean;
  createWorker?: () => Worker;
}

function createDriverLapWorker(): Worker {
  const options: WorkerOptions & Bun.WorkerOptions = { smol: true };
  return new Worker(IS_COMPILED ? "./apps/backend/src/driver-profile/lap-worker-entry.ts" : new URL("./lap-worker-entry.ts", import.meta.url), options);
}

const lapIdsOf = (request: DriverLapRequest): number[] => request.laps.map(({ lapId }) => lapId);
const describeLaps = (lapIds: readonly number[]): string => `${lapIds.length === 1 ? "lap" : "laps"} ${lapIds.join(", ")}`;

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function createDriverLapPool({
  size = Math.min(4, Math.max(1, availableParallelism() - 1)),
  lapTimeoutMs = LAP_TIMEOUT_MS,
  idleShutdownMs = IDLE_SHUTDOWN_MS,
  isRecording = isSessionActive,
  createWorker = createDriverLapWorker,
}: DriverLapPoolOptions = {}): DriverLapPool {
  const live = new Set<LapWorker>();
  const idle: LapWorker[] = [];
  const queue: LapJob[] = [];
  const running = new Set<Promise<void>>();
  const shutdown = new AbortController();
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let closing: Promise<void> | null = null;

  const poolClosed = (request: DriverLapRequest) => {
    const lapIds = lapIdsOf(request);
    return new DriverLapError({ lapIds, reason: "pool-closed", message: `Driver profile analysis stopped before ${describeLaps(lapIds)} finished` });
  };
  const cancelled = (request: DriverLapRequest) => {
    const lapIds = lapIdsOf(request);
    return new DriverLapError({ lapIds, reason: "cancelled", message: `Driver profile analysis of ${describeLaps(lapIds)} was cancelled` });
  };

  function startWorker(): LapWorker {
    const worker = createWorker();
    const exit = Promise.withResolvers<void>();
    const entry: LapWorker = { worker, exited: exit.promise, segmentsRevision: trackSegmentsRevision(), failure: null, pending: null, stopping: null };
    const fail = (error: Error) => {
      entry.failure ??= error;
      entry.pending?.reject(entry.failure);
      const index = idle.indexOf(entry);
      if (index !== -1) idle.splice(index, 1);
    };
    worker.on("message", (reply: DriverLapWorkerReply) => entry.pending?.resolve(reply));
    worker.on("error", (error) => fail(error instanceof Error ? error : new Error(String(error))));
    worker.on("exit", (code) => {
      fail(new Error(`Driver lap worker exited (${code})`));
      live.delete(entry);
      exit.resolve();
    });
    live.add(entry);
    return entry;
  }

  function exitsInTime(entry: LapWorker): Promise<boolean> {
    return Effect.runPromise(Effect.promise(() => entry.exited.then(() => true)).pipe(
      Effect.timeoutOrElse({ duration: WORKER_EXIT_GRACE_MS, orElse: () => Effect.succeed(false) }),
    ));
  }

  async function terminate(entry: LapWorker): Promise<void> {
    void entry.worker.terminate();
    if (!await exitsInTime(entry)) live.delete(entry);
  }

  /** Lets the worker close its database handle first; a terminated worker cannot. */
  function stop(entry: LapWorker): Promise<void> {
    entry.stopping ??= (async () => {
      entry.worker.postMessage({ close: true } satisfies DriverLapWorkerMessage);
      if (!await exitsInTime(entry)) await terminate(entry);
    })();
    return entry.stopping;
  }

  const segmentsStale = (entry: LapWorker) => entry.segmentsRevision !== trackSegmentsRevision();

  function takeWorker(): LapWorker {
    for (let entry = idle.pop(); entry; entry = idle.pop()) {
      if (!segmentsStale(entry)) return entry;
      void stop(entry);
    }
    return startWorker();
  }

  async function release(entry: LapWorker, succeeded: boolean): Promise<void> {
    if (!succeeded || entry.failure) return terminate(entry);
    if (segmentsStale(entry)) return stop(entry);
    entry.worker.unref();
    idle.push(entry);
  }

  const processOn = (entry: LapWorker, request: DriverLapRequest) => Effect.tryPromise({
    try: () => {
      if (entry.failure) throw entry.failure;
      const pending = Promise.withResolvers<DriverLapWorkerReply>();
      entry.pending = pending;
      entry.worker.postMessage(request satisfies DriverLapWorkerMessage);
      return pending.promise;
    },
    catch: (cause) => new LapAttemptFailed({ message: errorMessage(cause), cause }),
  }).pipe(
    Effect.flatMap((reply) => "error" in reply
      ? Effect.fail(new LapAttemptFailed({ message: reply.error }))
      : Effect.succeed({ results: reply.results, stale: segmentsStale(entry) })),
    Effect.timeoutOrElse({
      duration: lapTimeoutMs * request.laps.length,
      orElse: () => Effect.fail(new LapAttemptFailed({ message: `timed out after ${lapTimeoutMs * request.laps.length} ms` })),
    }),
  );

  const attempt = (request: DriverLapRequest) => Effect.acquireUseRelease(
    Effect.try({
      try: () => {
        const entry = takeWorker();
        entry.worker.ref();
        return entry;
      },
      catch: (cause) => new LapAttemptFailed({ message: errorMessage(cause), cause }),
    }),
    (entry) => processOn(entry, request),
    (entry, exit) => Effect.promise(() => {
      entry.pending = null;
      return release(entry, Exit.isSuccess(exit));
    }),
  );

  /** Segments edited during an attempt would be missing from its insights, so it runs again on a fresh worker. */
  const processLaps = (request: DriverLapRequest): Effect.Effect<DriverLapResult[], LapAttemptFailed> => attempt(request).pipe(
    Effect.flatMap(({ results, stale }) => stale ? processLaps(request) : Effect.succeed(results)),
  );

  async function processJob(job: LapJob): Promise<void> {
    const lapIds = lapIdsOf(job.request);
    const exit = await Effect.runPromiseExit(processLaps(job.request).pipe(
      Effect.retry({ times: 1 }),
      Effect.mapError((failure) => new DriverLapError({
        lapIds,
        reason: "worker-failed",
        message: `Driver profile analysis failed for ${describeLaps(lapIds)}: ${failure.message}`,
        cause: failure,
      })),
    ), { signal: shutdown.signal });
    if (Exit.isSuccess(exit)) job.resolve(exit.value);
    else job.reject(closing ? poolClosed(job.request) : Cause.squash(exit.cause));
  }

  function pump(): void {
    const limit = isRecording() ? 1 : size;
    while (queue.length > 0 && running.size < limit) {
      clearTimeout(idleTimer);
      const task = processJob(queue.shift()!).finally(() => {
        running.delete(task);
        pump();
      });
      running.add(task);
    }
    if (running.size === 0 && idle.length > 0 && !closing) {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => { void Promise.all(idle.splice(0).map(stop)); }, idleShutdownMs);
      // An Effect sleep would keep the process alive for the whole idle period.
      idleTimer.unref();
    }
  }

  async function closeWorkers(): Promise<void> {
    clearTimeout(idleTimer);
    for (const job of queue.splice(0)) job.reject(poolClosed(job.request));
    shutdown.abort();
    await Promise.all(running);
    idle.length = 0;
    await Promise.all([...live].map(stop));
  }

  return {
    size,
    workerCount: () => live.size,
    run(request, signal) {
      if (closing) return Promise.reject(poolClosed(request));
      if (signal?.aborted) return Promise.reject(cancelled(request));
      const job: LapJob = { request, ...Promise.withResolvers<DriverLapResult[]>() };
      queue.push(job);
      signal?.addEventListener("abort", () => {
        const index = queue.indexOf(job);
        if (index === -1) return;
        queue.splice(index, 1);
        job.reject(cancelled(request));
      }, { once: true });
      pump();
      return job.promise;
    },
    close() {
      if (closing) return closing;
      const closed = Promise.withResolvers<void>();
      closing = closed.promise;
      closeWorkers().then(closed.resolve, closed.reject);
      return closing;
    },
  };
}

export const driverLapPool = createDriverLapPool();
