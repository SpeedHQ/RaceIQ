import type { Worker } from "node:worker_threads";
import { Cause, Data, Effect, Exit } from "effect";
import { AGING_STEP_MS, BACKGROUND_PRIORITY, IDLE_SHUTDOWN_MS, JOB_TIMEOUT_MS, WORKER_JOB_TYPES, workerPoolLimits, type WorkerJobType, type WorkerJobTypeConfig } from "./config";
import { errorMessage, workerJobError, type WorkerJobOptions, type WorkerJobOutput, type WorkerJobRunner, type WorkerJobToken } from "./job";
import type { WorkerMessage, WorkerReply } from "./protocol";

const WORKER_EXIT_GRACE_MS = 2_000;
const RECORDING_CHECK_MS = 250;
const ACTIVITY_GAP_MS = 300;

class AttemptFailed extends Data.TaggedError("AttemptFailed")<{ readonly message: string; readonly cause?: unknown }> {}

interface PoolWorker {
  readonly worker: Worker;
  /** Resolves when the worker exits, or when the pool gives up waiting for a terminated one. */
  readonly gone: PromiseWithResolvers<void>;
  /** Track segments the worker may have loaded; it never sees later edits. */
  readonly startRevision: number;
  failure: Error | null;
  pending: PromiseWithResolvers<WorkerReply> | null;
  stopping: Promise<void> | null;
  idleTimer: ReturnType<typeof setTimeout> | undefined;
}

interface PoolJob {
  readonly token: WorkerJobToken<unknown, unknown>;
  readonly input: unknown;
  readonly transfer: readonly ArrayBuffer[];
  readonly timeoutMs: number;
  readonly queuedAt: number;
  readonly interrupt: AbortController;
  /** The caller has its answer; nothing more should be attempted. */
  settled: boolean;
  /** The input buffers now belong to a worker, so the job cannot be sent again. */
  inputMoved: boolean;
  resolve(output: WorkerJobOutput<unknown>): void;
  reject(error: unknown): void;
}

interface TypeActivity {
  readonly listeners: Set<(active: boolean) => void>;
  running: number;
  active: boolean;
  gapTimer: ReturnType<typeof setTimeout> | undefined;
}

export interface WorkerPool extends WorkerJobRunner {
  /** Most jobs run at once; a worker runs one job at a time. */
  readonly size: number;
  workerCount(): number;
  /** Calls the listener when jobs of the type start and stop running; short gaps between jobs count as one run. */
  onActivityChange(type: WorkerJobType, listener: (active: boolean) => void): () => void;
  close(): Promise<void>;
}

export interface WorkerPoolOptions {
  createWorker: () => Worker;
  size: number;
  isRecording: () => boolean;
  /** Changes whenever track segments are edited; workers started before an edit do not serve later lap jobs. */
  segmentsRevision: () => number;
  /** Reports laps whose cached telemetry is out of date; every worker is told. Returns the unsubscribe function. */
  subscribeLapInvalidation: (listener: (lapId: number) => void) => () => void;
  jobTypes?: Readonly<Record<WorkerJobType, WorkerJobTypeConfig>>;
  now?: () => number;
  agingStepMs?: number;
  jobTimeoutMs?: number;
  idleShutdownMs?: number;
}

const usesTrackSegments = (job: PoolJob) => job.token.type !== "scene-asset";
const attemptFailed = (cause: unknown) => new AttemptFailed({ message: errorMessage(cause), cause });
const poolClosed = (token: WorkerJobToken<unknown, unknown>) => workerJobError(token, "pool-closed", "stopped because the worker pool closed");
const cancelled = (token: WorkerJobToken<unknown, unknown>) => workerJobError(token, "cancelled", "was cancelled");

export function createWorkerPool({
  createWorker,
  size,
  isRecording,
  segmentsRevision,
  subscribeLapInvalidation,
  jobTypes = WORKER_JOB_TYPES,
  now = () => performance.now(),
  agingStepMs = AGING_STEP_MS,
  jobTimeoutMs = JOB_TIMEOUT_MS,
  idleShutdownMs = IDLE_SHUTDOWN_MS,
}: WorkerPoolOptions): WorkerPool {
  const limits = workerPoolLimits(size, jobTypes);
  const live = new Set<PoolWorker>();
  const idle: PoolWorker[] = [];
  /** In arrival order. */
  const queue: PoolJob[] = [];
  const running = new Map<PoolJob, Promise<void>>();
  const activity = new Map<WorkerJobType, TypeActivity>();
  let recordingTimer: ReturnType<typeof setInterval> | undefined;
  let closing: Promise<void> | null = null;

  const segmentsStale = (entry: PoolWorker) => entry.startRevision !== segmentsRevision();

  function activityOf(type: WorkerJobType): TypeActivity {
    let entry = activity.get(type);
    if (!entry) {
      entry = { listeners: new Set(), running: 0, active: false, gapTimer: undefined };
      activity.set(type, entry);
    }
    return entry;
  }

  function setActive(entry: TypeActivity, next: boolean): void {
    clearTimeout(entry.gapTimer);
    entry.gapTimer = undefined;
    if (entry.active === next) return;
    entry.active = next;
    for (const listener of entry.listeners) listener(next);
  }

  function endActivityAfterGap(entry: TypeActivity): void {
    if (entry.running > 0 || !entry.active) return;
    entry.gapTimer ??= setTimeout(() => setActive(entry, false), ACTIVITY_GAP_MS);
    entry.gapTimer.unref();
  }

  function startWorker(): PoolWorker {
    const worker = createWorker();
    const entry: PoolWorker = {
      worker,
      gone: Promise.withResolvers<void>(),
      startRevision: segmentsRevision(),
      failure: null,
      pending: null,
      stopping: null,
      idleTimer: undefined,
    };
    const fail = (error: Error) => {
      entry.failure ??= error;
      entry.pending?.reject(entry.failure);
      takeFromIdle(entry);
    };
    worker.on("message", (reply: WorkerReply) => entry.pending?.resolve(reply));
    worker.on("error", (error) => {
      fail(error instanceof Error ? error : new Error(String(error)));
      if (!entry.pending) void terminate(entry);
    });
    worker.on("exit", (code) => {
      fail(new Error(`Pool worker exited (${code})`));
      forget(entry);
    });
    live.add(entry);
    return entry;
  }

  function takeFromIdle(entry: PoolWorker): void {
    clearTimeout(entry.idleTimer);
    const index = idle.indexOf(entry);
    if (index !== -1) idle.splice(index, 1);
  }

  function forget(entry: PoolWorker): void {
    live.delete(entry);
    entry.gone.resolve();
  }

  function exitsInTime(entry: PoolWorker): Promise<boolean> {
    return Effect.runPromise(Effect.promise(() => entry.gone.promise.then(() => true)).pipe(
      Effect.timeoutOrElse({ duration: WORKER_EXIT_GRACE_MS, orElse: () => Effect.succeed(false) }),
    ));
  }

  async function terminate(entry: PoolWorker): Promise<void> {
    void entry.worker.terminate();
    if (!await exitsInTime(entry)) forget(entry);
  }

  /** Lets the worker close its database handle first; a terminated worker cannot. */
  function stop(entry: PoolWorker): Promise<void> {
    entry.stopping ??= (async () => {
      entry.worker.postMessage({ close: true } satisfies WorkerMessage);
      if (!await exitsInTime(entry)) await terminate(entry);
    })();
    return entry.stopping;
  }

  function broadcast(message: WorkerMessage): void {
    for (const entry of live) {
      if (!entry.failure && !entry.stopping) entry.worker.postMessage(message);
    }
  }

  async function takeWorker(job: PoolJob): Promise<PoolWorker> {
    while (!job.interrupt.signal.aborted) {
      for (let entry = idle.at(-1); entry; entry = idle.at(-1)) {
        takeFromIdle(entry);
        if (!usesTrackSegments(job) || !segmentsStale(entry)) {
          entry.worker.ref();
          return entry;
        }
        void stop(entry);
      }
      if (live.size < size) return startWorker();
      // Only workers on their way out can fill the pool here: every other one is idle or held by another running job.
      await Promise.race([...live].map((entry) => entry.gone.promise));
    }
    throw new Error("The job was stopped before it reached a worker");
  }

  async function release(entry: PoolWorker, job: PoolJob, replied: boolean): Promise<void> {
    entry.pending = null;
    if (entry.failure) return terminate(entry);
    if (closing) return stop(entry);
    if (!replied) return terminate(entry);
    if (usesTrackSegments(job) && segmentsStale(entry)) return stop(entry);
    entry.worker.unref();
    idle.push(entry);
    entry.idleTimer = setTimeout(() => {
      takeFromIdle(entry);
      void stop(entry);
    }, idleShutdownMs);
    entry.idleTimer.unref();
  }

  const processOn = (entry: PoolWorker, job: PoolJob) => Effect.tryPromise({
    try: () => {
      if (entry.failure) throw entry.failure;
      const pending = Promise.withResolvers<WorkerReply>();
      entry.pending = pending;
      entry.worker.postMessage({ job: job.token.name, input: job.input } satisfies WorkerMessage, [...job.transfer]);
      job.inputMoved = job.transfer.length > 0;
      return pending.promise;
    },
    catch: attemptFailed,
  }).pipe(
    Effect.map((reply) => ({ reply, stale: usesTrackSegments(job) && segmentsStale(entry) })),
    Effect.timeoutOrElse({
      duration: job.timeoutMs,
      orElse: () => Effect.fail(new AttemptFailed({ message: `timed out after ${job.timeoutMs} ms` })),
    }),
  );

  const attempt = (job: PoolJob) => Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => takeWorker(job), catch: attemptFailed }),
    (entry) => processOn(entry, job),
    (entry, exit) => Effect.promise(() => release(entry, job, Exit.isSuccess(exit))),
  );

  /** Segments edited during an attempt would be missing from its result, so it runs again on a fresh worker. */
  const runToCompletion = (job: PoolJob): Effect.Effect<WorkerJobOutput<unknown>, AttemptFailed> => attempt(job).pipe(
    Effect.flatMap(({ reply, stale }) => {
      if ("error" in reply) return Effect.fail(new AttemptFailed({ message: reply.error }));
      if (!stale || job.settled) return Effect.succeed(reply);
      if (job.inputMoved) return Effect.fail(new AttemptFailed({ message: "track segments changed and its transferred input cannot be sent again" }));
      return runToCompletion(job);
    }),
  );

  async function processJob(job: PoolJob): Promise<void> {
    const exit = await Effect.runPromiseExit(runToCompletion(job).pipe(
      Effect.retry({ times: 1, while: () => !job.settled && !job.inputMoved }),
      Effect.mapError((failure) => workerJobError(job.token, "worker-failed", `failed: ${failure.message}`, failure)),
    ), { signal: job.interrupt.signal });
    if (Exit.isSuccess(exit)) job.resolve(exit.value);
    else job.reject(Cause.squash(exit.cause));
  }

  function start(job: PoolJob): void {
    const type = activityOf(job.token.type);
    type.running++;
    running.set(job, processJob(job).finally(() => {
      running.delete(job);
      type.running--;
      endActivityAfterGap(type);
      pump();
    }));
    setActive(type, true);
  }

  function stopJobsRejectedWhileRecording(): void {
    const rejects = (job: PoolJob) => jobTypes[job.token.type].whileRecording === "reject";
    const recordingError = (job: PoolJob) => workerJobError(job.token, "recording", "is unavailable while recording");
    for (const job of queue.filter(rejects)) {
      queue.splice(queue.indexOf(job), 1);
      job.reject(recordingError(job));
    }
    for (const job of [...running.keys()].filter(rejects)) {
      job.reject(recordingError(job));
      job.interrupt.abort();
      setActive(activityOf(job.token.type), false);
    }
  }

  function backgroundRunning(): number {
    let count = 0;
    for (const { token } of running.keys()) if (jobTypes[token.type].priority === BACKGROUND_PRIORITY) count++;
    return count;
  }

  function takeNextJob(recording: boolean): PoolJob | undefined {
    if (queue.length === 0 || running.size >= (recording ? limits.recording : size)) return undefined;
    const backgroundFull = backgroundRunning() >= limits.background;
    const time = now();
    let next = -1;
    let nextPriority = Infinity;
    for (const [index, { token: { type }, queuedAt }] of queue.entries()) {
      const { priority } = jobTypes[type];
      if (activityOf(type).running >= limits.perType(type) || (backgroundFull && priority === BACKGROUND_PRIORITY)) continue;
      const effectivePriority = priority - Math.floor((time - queuedAt) / agingStepMs);
      if (effectivePriority < nextPriority) {
        next = index;
        nextPriority = effectivePriority;
      }
    }
    return next === -1 ? undefined : queue.splice(next, 1)[0];
  }

  function pump(): void {
    if (closing) return;
    const recording = isRecording();
    if (recording) stopJobsRejectedWhileRecording();
    for (let job = takeNextJob(recording); job; job = takeNextJob(recording)) start(job);
    // Jobs only wait while others run, so this also notices a recording that ends with jobs still queued.
    if (running.size > 0) {
      recordingTimer ??= setInterval(pump, RECORDING_CHECK_MS);
    } else {
      clearInterval(recordingTimer);
      recordingTimer = undefined;
    }
  }

  function submit(token: WorkerJobToken<unknown, unknown>, input: unknown, { signal, units = 1, transfer = [] }: WorkerJobOptions): Promise<WorkerJobOutput<unknown>> {
    if (closing) return Promise.reject(poolClosed(token));
    if (signal?.aborted) return Promise.reject(cancelled(token));
    const outcome = Promise.withResolvers<WorkerJobOutput<unknown>>();
    const settle = () => {
      job.settled = true;
      signal?.removeEventListener("abort", cancel);
    };
    const job: PoolJob = {
      token,
      input,
      transfer,
      timeoutMs: jobTimeoutMs * Math.max(1, units),
      queuedAt: now(),
      interrupt: new AbortController(),
      settled: false,
      inputMoved: false,
      resolve(output) {
        settle();
        outcome.resolve(output);
      },
      reject(error) {
        settle();
        outcome.reject(error);
      },
    };
    function cancel(): void {
      const index = queue.indexOf(job);
      if (index !== -1) queue.splice(index, 1);
      job.reject(cancelled(token));
    }
    signal?.addEventListener("abort", cancel, { once: true });
    queue.push(job);
    pump();
    return outcome.promise;
  }

  const stopInvalidationRelay = subscribeLapInvalidation((lapId) => broadcast({ invalidate: lapId }));

  async function closeWorkers(): Promise<void> {
    clearInterval(recordingTimer);
    stopInvalidationRelay();
    for (const job of queue.splice(0)) job.reject(poolClosed(job.token));
    for (const job of running.keys()) {
      job.reject(poolClosed(job.token));
      job.interrupt.abort();
    }
    for (const type of activity.values()) setActive(type, false);
    await Promise.all(running.values());
    for (const entry of [...idle]) takeFromIdle(entry);
    await Promise.all([...live].map(stop));
  }

  return {
    size,
    workerCount: () => live.size,
    onActivityChange(type, listener) {
      const { listeners } = activityOf(type);
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    run<Input, Result>(token: WorkerJobToken<Input, Result>, input: Input, options: WorkerJobOptions = {}) {
      return submit(token, input, options) as Promise<WorkerJobOutput<Result>>;
    },
    retireArchives: () => broadcast({ retire: true }),
    close() {
      if (closing) return closing;
      const closed = Promise.withResolvers<void>();
      closing = closed.promise;
      closeWorkers().then(closed.resolve, closed.reject);
      return closing;
    },
  };
}
