import { Effect, Fiber } from "effect";
import { memorySnapshot } from "./system-summary";

const SAMPLE_MS = 100;
const REPORT_BLOCKED_MS = 250;

const monitorEventLoop = Effect.gen(function* () {
  while (true) {
    const started = performance.now();
    yield* Effect.sleep(SAMPLE_MS);
    const blockedMs = performance.now() - started - SAMPLE_MS;
    if (blockedMs > REPORT_BLOCKED_MS) yield* Effect.sync(() => console.warn(`[EventLoop] Main thread blocked for ${Math.round(blockedMs)}ms (${memorySnapshot()})`));
  }
});

export function startEventLoopMonitor(): () => Promise<void> {
  const fiber = Effect.runFork(monitorEventLoop);
  return () => Effect.runPromise(Fiber.interrupt(fiber)).then(() => undefined);
}
