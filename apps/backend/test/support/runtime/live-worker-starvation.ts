import { existsSync, readFileSync } from "node:fs";

export interface Interval { from: number; to: number }

export const STARVATION_CHANNEL = "raceiq-live-worker-starvation";
const SCHEDULER_STATS = "/proc/thread-self/schedstat";

/** Milliseconds this thread was ready to run while other programs held every CPU. */
const waitedForCpu = () => Number(readFileSync(SCHEDULER_STATS, "utf8").split(" ")[1]) / 1e6;

/**
 * Reports when the machine gave this thread no CPU. Only Linux tells a starved thread from a stuck one;
 * a thread that blocks or computes for too long is not starved, so elsewhere nothing is reported.
 */
export function watchStarvation(report: (interval: Interval) => void): void {
  if (!existsSync(SCHEDULER_STATS)) return;
  let waited = waitedForCpu();
  setInterval(() => {
    const now = waitedForCpu();
    const to = Date.now();
    if (now - waited > 5) report({ from: to - (now - waited), to });
    waited = now;
  }, 5).unref();
}

/** Longest time between `moments`, leaving out the time in which a thread was starved. */
export function longestGap(moments: number[], starved: Interval[]): number {
  const ordered = starved.toSorted((a, b) => a.from - b.from);
  return Math.max(...moments.slice(1).map((to, index) => {
    let from = moments[index]!;
    let gap = to - from;
    for (const interval of ordered) {
      const start = Math.max(from, interval.from);
      const end = Math.min(to, interval.to);
      if (end <= start) continue;
      gap -= end - start;
      from = end;
    }
    return gap;
  }));
}
