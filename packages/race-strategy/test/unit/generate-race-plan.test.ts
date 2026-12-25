import { describe, expect, test } from "bun:test";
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
