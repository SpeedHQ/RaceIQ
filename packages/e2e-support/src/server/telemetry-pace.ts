import { setTimeout as delay } from "node:timers/promises";

const MAX_LAG_MS = 30;

/**
 * Paces simulated telemetry at one send per `intervalMs`. It keeps a schedule because a timer sleeps longer than
 * asked, up to 15 ms on Windows. After a stall it catches up by at most `MAX_LAG_MS`, so a burst cannot overflow
 * the server's UDP buffer.
 */
export function telemetryPace(intervalMs: number): () => Promise<void> {
  let next = performance.now();
  return async () => {
    next = Math.max(next + intervalMs, performance.now() - MAX_LAG_MS);
    const wait = next - performance.now();
    if (wait >= 1) await delay(wait);
  };
}
