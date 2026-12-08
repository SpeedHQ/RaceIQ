import type { RacePlanBaseline } from "@raceiq/shared/racing/live/race-plan";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";

export type PlanningMetric = "fuel" | "energy" | 0 | 1 | 2 | 3;
type PlanningSource = StintSummary | RacePlanBaseline;

/** Fewer eligible laps than this make a p95 indistinguishable from the worst lap. */
export const PLANNING_P95_MIN_LAPS = 5;
/** Smallest band above the planning rate before live use counts as over plan. */
export const ADHERENCE_MIN_BAND_FRACTION = 0.03;

function metricRate(source: PlanningSource, metric: PlanningMetric): MetricRate | undefined {
  if (metric === "fuel") return source.fuel;
  return metric === "energy" ? source.virtualEnergy : source.tires[metric];
}

function measured(rate: MetricRate | undefined): rate is MetricRate & { value: number } {
  return rate != null && rate.value != null && Number.isFinite(rate.value) && rate.value >= 0 && rate.eligibleLaps >= 1;
}

function stintPlanningRate(stint: StintSummary, metric: PlanningMetric): number | null {
  const rate = metricRate(stint, metric);
  if (!measured(rate)) return null;
  const statistics = metric === "fuel" ? stint.rateStatistics?.fuel : metric === "energy" ? undefined : stint.rateStatistics?.tires[metric];
  const p95 = statistics?.p95;
  const usable = rate.eligibleLaps >= PLANNING_P95_MIN_LAPS && p95 != null && Number.isFinite(p95);
  return usable ? Math.max(rate.value, p95) : rate.value;
}

/**
 * Per-lap rate a plan is sized on: p95 of a stint with enough eligible laps, else its mean;
 * aggregates weight each source stint by eligible laps. The margin scales the result.
 */
export function planningRate(source: PlanningSource, metric: PlanningMetric, safetyMarginFraction = 0): number | null {
  const own = metricRate(source, metric);
  if (!measured(own)) return null;
  let base = own.value;
  if ("sources" in source) {
    let weight = 0;
    let total = 0;
    for (const stint of source.sources) {
      const value = stintPlanningRate(stint, metric);
      if (value == null) continue;
      const laps = metricRate(stint, metric)!.eligibleLaps;
      weight += laps;
      total += value * laps;
    }
    if (weight > 0) base = Math.max(base, total / weight);
  } else {
    base = stintPlanningRate(source, metric) ?? base;
  }
  return base * (1 + safetyMarginFraction);
}

/** Live rate above this means the plan's sizing no longer covers observed use. */
export function overPlanThreshold(source: PlanningSource, metric: PlanningMetric, safetyMarginFraction = 0): number | null {
  return planningRate(source, metric, Math.max(safetyMarginFraction, ADHERENCE_MIN_BAND_FRACTION));
}
