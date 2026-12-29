/**
 * Some simulators refresh lap distance far slower than position (LMU: 5 Hz against 100 Hz), so the raw value holds
 * for ~9 m and then jumps. Spreads each held step along the driven path between refreshes, in place.
 */
export function spreadHeldDistances(recorded: number[], path: readonly number[]): void {
  let start = 0;
  for (let next = 1; next < recorded.length; next++) {
    const from = recorded[start]!, step = recorded[next]! - from;
    if (step === 0) continue;
    const driven = path[next]! - path[start]!;
    if (driven > 0) {
      for (let held = start + 1; held < next; held++) recorded[held] = from + step * ((path[held]! - path[start]!) / driven);
    }
    start = next;
  }
}
