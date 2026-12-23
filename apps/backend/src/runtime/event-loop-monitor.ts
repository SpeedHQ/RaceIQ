import { Effect, Fiber } from "effect";
import { startStallProfiler } from "./stall-profiler";
import { memorySnapshot } from "./system-summary";

const PROFILE_STALLS = process.env.NODE_ENV !== "production";
const SAMPLE_MS = PROFILE_STALLS ? 20 : 100;
const REPORT_BLOCKED_MS = 250;
const PROFILE_BLOCKED_MS = 40;

const monitorEventLoop = Effect.gen(function* () {
  const profiler = PROFILE_STALLS
    ? yield* Effect.acquireRelease(Effect.sync(startStallProfiler), (active) => Effect.sync(() => active.stop()))
    : undefined;
  while (true) {
    const started = performance.now();
    yield* Effect.sleep(SAMPLE_MS);
    const blockedMs = performance.now() - started - SAMPLE_MS;
    if (blockedMs > REPORT_BLOCKED_MS) yield* Effect.sync(() => console.warn(`[EventLoop] Main thread blocked for ${Math.round(blockedMs)}ms (${memorySnapshot()})`));
    if (profiler) yield* Effect.sync(() => (blockedMs > PROFILE_BLOCKED_MS ? profiler.capture(blockedMs) : profiler.rotateIfDue()));
  }
}).pipe(Effect.scoped);

export function startEventLoopMonitor(): () => Promise<void> {
  const fiber = Effect.runFork(monitorEventLoop);
  return () => Effect.runPromise(Fiber.interrupt(fiber)).then(() => undefined);
}
