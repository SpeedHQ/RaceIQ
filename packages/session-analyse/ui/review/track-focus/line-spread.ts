import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import { severityColor } from "@raceiq/scene-3d/colors";

// Same threshold server-side (packages/backend-core/lap-analysis/consistency.ts LINE_SPREAD_THRESHOLD_M).
export const LINE_SPREAD_THRESHOLD_M = 1.5;

export function spreadColor(spreadM: number): string {
  return spreadM < LINE_SPREAD_THRESHOLD_M ? severityColor(0) : spreadM < LINE_SPREAD_THRESHOLD_M * 2 ? severityColor(1) : severityColor(3);
}

/** Linear-interpolate `spreadM` at fraction `f` along the trace's own fracs array. */
export function spreadAt(trace: LineSpreadTrace, f: number): number {
  const { fracs, spreadM } = trace;
  const n = fracs.length;
  if (n === 0) return 0;
  if (n === 1 || f <= fracs[0]) return spreadM[0];
  if (f >= fracs[n - 1]) return spreadM[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (fracs[mid] <= f) lo = mid;
    else hi = mid;
  }
  const span = fracs[hi] - fracs[lo];
  if (span <= 0) return spreadM[lo];
  const t = (f - fracs[lo]) / span;
  return spreadM[lo] + (spreadM[hi] - spreadM[lo]) * t;
}
