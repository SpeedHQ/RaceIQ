import { Effect } from "effect";

const INITIAL_RESTART_DELAY_MS = 250;
const MAX_RESTART_DELAY_MS = 10_000;
const STABLE_RUN_MS = 60_000;

/** One worker from start to exit. */
export interface WorkerRun {
  readonly exited: Promise<void>;
  stop(): void;
  terminate(): void;
}

interface WorkerSupervision {
  label: string;
  stopTimeoutMs: number;
  start(): WorkerRun;
  ended(): void;
}

/** Restarts the worker with a growing delay until interrupted, then stops it. */
export function superviseWorker({ label, stopTimeoutMs, start, ended }: WorkerSupervision): Effect.Effect<void> {
  const stopRun = (run: WorkerRun): Effect.Effect<void> => Effect.sync(() => run.stop()).pipe(
    Effect.andThen(Effect.interruptible(Effect.promise(() => run.exited))),
    Effect.timeoutOrElse({
      duration: stopTimeoutMs,
      orElse: () => Effect.promise(async () => {
        console.error(`[${label}] Worker did not stop in time; terminating it`);
        run.terminate();
        await run.exited;
      }),
    }),
  );
  const runOnce = Effect.scoped(Effect.gen(function* () {
    const run = yield* Effect.acquireRelease(Effect.sync(start), stopRun);
    yield* Effect.promise(() => run.exited);
  })).pipe(Effect.ensuring(Effect.sync(ended)));
  return Effect.gen(function* () {
    let delayMs = INITIAL_RESTART_DELAY_MS;
    while (true) {
      const startedAt = performance.now();
      yield* runOnce;
      if (performance.now() - startedAt > STABLE_RUN_MS) delayMs = INITIAL_RESTART_DELAY_MS;
      yield* Effect.sleep(delayMs);
      delayMs = Math.min(delayMs * 2, MAX_RESTART_DELAY_MS);
    }
  });
}
