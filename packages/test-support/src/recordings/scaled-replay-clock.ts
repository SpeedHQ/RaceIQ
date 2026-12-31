import { spyOn } from "bun:test";

const REPLAY_CLOCK_SCALE = 8;

/**
 * Runs `performance.now` and `Date.now` faster than real time, so capture admission at the recording frequency does not
 * pace a replay in real seconds. Timers stay real. Returns the restore function; call it once capture has stopped.
 */
export function installScaledReplayClock(dateSkewMs: () => number = () => 0): () => void {
  const realPerformanceNow = performance.now.bind(performance);
  const realDateNow = Date.now.bind(Date);
  const performanceOrigin = realPerformanceNow();
  const dateOrigin = realDateNow();
  const performanceClock = spyOn(performance, "now").mockImplementation(
    () => performanceOrigin + (realPerformanceNow() - performanceOrigin) * REPLAY_CLOCK_SCALE,
  );
  const dateClock = spyOn(Date, "now").mockImplementation(
    () => dateOrigin + (realDateNow() - dateOrigin) * REPLAY_CLOCK_SCALE + dateSkewMs(),
  );
  return () => {
    performanceClock.mockRestore();
    dateClock.mockRestore();
  };
}
