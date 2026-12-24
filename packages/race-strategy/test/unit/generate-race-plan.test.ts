import { describe, expect, test } from "bun:test";
import type { RacePlanBaseline } from "@raceiq/race-strategy-core/contracts/race-plan";
import { planningRate } from "@raceiq/race-strategy-core/contracts/planning-rate";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { generateRacePlanStints } from "@raceiq/race-strategy-core/contracts/generate-race-plan";
import { StintMetricAccumulator, type StintIdentity } from "@raceiq/race-strategy-core/server/stint-accumulator";
import type { LapMetricContribution } from "@raceiq/race-strategy-core/server/lap-metrics";

const thresholds = () => ({ cliffPct: 40, deadPct: 20 });

function stintSource(eligibleLaps: number): StintSummary {
  const tire = { value: 0.001, unit: "wearFraction/lap", eligibleLaps, source: "current-stint", provisional: false, unavailableReason: null };
  const tireStatistics = { p50: 0.001, p95: 0.001 };
  return {
    id: "stint-1", sessionId: 1, gameId: "fm-2023", fuelUnit: "L", compounds: ["soft", "soft", "soft", "soft"],
    fuel: { value: 2, unit: "L/lap", eligibleLaps, source: "current-stint", provisional: false, unavailableReason: null },
    tires: [tire, tire, tire, tire],
    rateStatistics: { fuel: { p50: 2, p95: 2.4 }, tires: [tireStatistics, tireStatistics, tireStatistics, tireStatistics] },
  } as unknown as StintSummary;
}

describe("generateRacePlanStints planning rate", () => {
  test("sizes stints and start fuel on p95 plus the safety margin", () => {
    const stints = generateRacePlanStints(stintSource(6), 60, 50, 2, thresholds, 0, 0.05)!;
    const maxLaps = Math.floor(48 / (2.4 * 1.05));
    let start = 0;
    for (const stint of stints) {
      const laps = stint.endLap - start;
      expect(laps).toBeLessThanOrEqual(maxLaps);
      expect(stint.startFuel).toBeCloseTo(Math.min(50, laps * 2.4 * 1.05 + 2));
      expect(stint.changeTires).toBeUndefined();
      start = stint.endLap;
    }
    expect(start).toBe(60);
  });

  test("a source with fewer than five eligible laps plans on its mean", () => {
    const stints = generateRacePlanStints(stintSource(4), 60, 50, 2, thresholds)!;
    expect(Math.max(...stints.map((stint, index) => stint.endLap - (stints[index - 1]?.endLap ?? 0)))).toBeLessThanOrEqual(24);
    expect(stints[0]!.startFuel).toBeCloseTo((stints[0]!.endLap) * 2 + 2);
  });
});

describe("generateRacePlanStints on an aggregate baseline", () => {
  const mean = 2.35;
  const stint = stintSource(8);
  const baseline = {
    gameId: "fm-2023", fuelUnit: "L", compounds: stint.compounds, tires: stint.tires,
    fuel: { ...stint.fuel, value: mean },
    sources: [{ ...stint, fuel: { ...stint.fuel, value: mean }, rateStatistics: { ...stint.rateStatistics!, fuel: { p50: mean, p95: 3.2 } } }],
  } as unknown as RacePlanBaseline;

  test("AF8 stint length is bounded by the p95 fuel rate times one plus the safety margin", () => {
    const reserve = 2;
    const defaultRate = planningRate(baseline, "fuel", 0.03)!;
    expect(defaultRate, "spread makes p95 exceed the mean").toBeGreaterThan(mean * 1.03);
    const capacity = Number((reserve + defaultRate * 4.2).toFixed(3));
    const boundLaps = (rate: number) => Math.floor((capacity - reserve) / rate);
    expect(boundLaps(mean * 1.03)).toBeGreaterThan(boundLaps(defaultRate));
    expect(boundLaps(defaultRate)).toBe(4);
    expect(boundLaps(planningRate(baseline, "fuel", 0.1)!)).toBe(3);
    const endLaps = (margin: number) => generateRacePlanStints(baseline, 12, capacity, reserve, thresholds, 0, margin)!.map((item) => item.endLap);
    expect(endLaps(0.03)).toEqual([4, 8, 12]);
    expect(endLaps(0.1)).toEqual([3, 6, 9, 12]);
  });
});

describe("stint statistics percentiles", () => {
  function p95After(count: number): number | null {
    const accumulator = new StintMetricAccumulator({ fuelUnit: "L" } as unknown as StintIdentity);
    let summary = accumulator.snapshot();
    for (let lap = 1; lap <= count; lap++) {
      summary = accumulator.add(lap, { fuelUsed: lap, tireWear: [null, null, null, null], thermalState: "warm",
        measuredFuelUsed: null, fuelCoverage: "unavailable", fuelExcludedReason: null, exclusionReason: null,
        tireExcludedReasons: [null, null, null, null], virtualEnergyUsed: null, lapTimeSeconds: null } as unknown as LapMetricContribution);
    }
    return summary.rateStatistics!.fuel.p95;
  }

  test("nearest rank: 5 samples give the largest, 10 samples the 10th", () => {
    expect(p95After(5)).toBe(5);
    expect(p95After(10)).toBe(10);
    expect(p95After(20)).toBe(19);
  });
});
