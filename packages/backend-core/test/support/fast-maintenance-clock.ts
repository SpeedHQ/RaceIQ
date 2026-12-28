const FAST_TICK_MS = 20;
const startInterval = globalThis.setInterval;

// fallow-ignore-next-line unused-export -- pipeline-lifecycle.test.ts imports this inside a script string it runs in a child process
export const maintenanceClock = { completedTicks: 0 };

/** Import before live-pipeline: its maintenance interval starts when the module loads. */
globalThis.setInterval = ((callback: () => void, delay?: number) => {
  // Match the owner, not the delay, so another module's timer can never count as a maintenance tick.
  if (!new Error().stack?.includes("live-pipeline.ts")) return startInterval(callback, delay);
  return startInterval(() => {
    callback();
    maintenanceClock.completedTicks += 1;
  }, FAST_TICK_MS);
}) as typeof setInterval;
