import { describe, expect, test } from "bun:test";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { StintSummary } from "@raceiq/shared/racing/live/strategy";
import { aggregateLapMetrics } from "@raceiq/race-strategy-core/server";
import { strategyContext, StrategyBoundary, StrategyBoundaryTracker } from "@raceiq/race-strategy-core/server";
import { generateRacePlanStints } from "@raceiq/race-strategy-core/contracts/generate-race-plan";
import { accumulator, metric, packet } from "../support/strategy-fixtures";
import { initStrategyTestAdapters } from "../support/init";

initStrategyTestAdapters();

describe("durable stint strategy contract", () => {
  test("staged statistic populations are isolated when a fork is rejected", () => {
    const acc = accumulator(1, 1);
    acc.add(1, { ...metric(), fuelUsed: 0, tireWear: [0, 0, 0, 0] });
    const staged = acc.fork();
    staged.add(2, { ...metric(), fuelUsed: 0.08, tireWear: [0.08, null, 0.08, null] });
    expect(staged.snapshot().rateStatistics?.fuel).toEqual({ p50: 0, p95: 0.08 });
    expect(acc.snapshot().rateStatistics?.fuel).toEqual({ p50: 0, p95: 0 });
    acc.add(2, { ...metric(), fuelUsed: 0.02, tireWear: [0.02, 0.02, 0.02, 0.02] });
    expect(acc.snapshot().rateStatistics?.fuel).toEqual({ p50: 0, p95: 0.02 });
    expect(staged.snapshot().rateStatistics?.tires[0]).toEqual({ p50: 0, p95: 0.08 });
  });
  test("an invalid lap measures its consumption only when its telemetry reaches the line", () => {
    const measure = (clock: number) => aggregateLapMetrics([packet(0.8), { ...packet(0.78, 0.108, 2_000), CurrentLap: clock }],
      { valid: false, lapTimeSeconds: 60, fuelUnit: "tankFraction", allowContinuousWear: true });
    expect(measure(59.5).fuelUsed).toBeCloseTo(0.02, 4);
    expect(measure(47.9)).toMatchObject({ fuelUsed: null, tireWear: [null, null, null, null], fuelExcludedReason: "invalid-lap" });
  });
  test("cold laps keep their own statistics and stay out of hot averages", () => {
    const acc = accumulator(1, 1);
    for (let lap = 1; lap <= 3; lap++) acc.add(lap, { ...metric(), fuelUsed: 0.02, tireWear: [0.02, 0.02, 0.02, 0.02] });
    const summary = acc.add(4, { ...metric(0.06, 0.06), fuelUsed: 0.06, tireWear: [0.06, 0.06, 0.06, 0.06], thermalState: "cold" });
    expect(summary.rateStatistics?.fuel).toEqual({ p50: 0.02, p95: 0.02 });
    expect(summary.coldRateStatistics).toEqual({ p50: 0.06, p95: 0.06 });
    expect(summary.coldTireRateStatistics?.[0]).toEqual({ p50: 0.06, p95: 0.06 });
    expect(summary.coldLaps).toBe(1);
    expect(summary.fuel.value).toBeCloseTo(0.02);
    expect(summary.fuel.eligibleLaps).toBe(3);
    expect(summary.tires[0].value).toBeCloseTo(0.02);
    expect(summary.tires[0].eligibleLaps).toBe(3);
  });
  test("thermal state uses the game's per-compound optimal range and a measured core channel", () => {
    const options = { valid: true, lapTimeSeconds: 60, fuelUnit: "tankFraction" as const, allowContinuousWear: true };
    const frame = (gameId: TelemetryPacket["gameId"], core: { acc?: number; carcass?: number; compound?: string }, index: number) => ({
      ...packet(0.8, 0.1, 1_000 + index * 100), gameId, Speed: 20,
      ...(core.compound != null ? { f1: { tyreCompound: core.compound } } : {}),
      ...(core.acc != null ? { acc: { tireCoreTemp: [core.acc, core.acc, core.acc, core.acc] } } : {}),
      ...(core.carcass != null ? { TireCarcassTempFL: core.carcass, TireCarcassTempFR: core.carcass, TireCarcassTempRL: core.carcass, TireCarcassTempRR: core.carcass } : {}),
    }) as unknown as TelemetryPacket;
    const frames = (core: { acc?: number; carcass?: number; compound?: string }, gameId: TelemetryPacket["gameId"] = "fm-2023", count = 30) =>
      Array.from({ length: count }, (_, index) => frame(gameId, core, index));
    expect(aggregateLapMetrics(frames({ acc: 74 }), options).thermalState).toBe("cold");
    expect(aggregateLapMetrics(frames({ acc: 76 }), options).thermalState).toBe("warm");
    expect(aggregateLapMetrics(frames({ carcass: 74, compound: "soft" }, "f1-2025"), options).thermalState).toBe("cold");
    expect(aggregateLapMetrics(frames({ carcass: 72, compound: "wet" }, "f1-2025"), options).thermalState).toBe("warm");
    expect(aggregateLapMetrics(frames({ acc: 90 }, "fm-2023", 29), options).thermalState).toBe("unavailable");
    // LMU and Forza expose surface temperature only; that must never count as core.
    expect(aggregateLapMetrics(frames({}, "lmu"), options).thermalState).toBe("unavailable");
    expect(metric().thermalState).toBe("unavailable");
  });
  test("generated strategies respect exact fuel boundaries, tire limits and missing evidence", () => {
    const acc = accumulator(1, 1);
    acc.add(1, metric());
    const source = acc.close("pit-visit", "observed", "2025-01-01T00:01:00.000Z");
    source.compounds = ["default", "default", "default", "default"];
    source.fuel.value = 0.02;
    const thresholds = () => ({ cliffPct: 80, deadPct: 20 });
    const fuelLimited = generateRacePlanStints(source, 12, 0.115, 0.01, thresholds)!;
    expect(fuelLimited.map((stint) => stint.endLap)).toEqual([4, 8, 12]);
    expect(fuelLimited.map((stint) => stint.sourceStintId)).toEqual([source.id, source.id, source.id]);
    expect(generateRacePlanStints(source, 3, 0.03, 0.01, thresholds)?.map((stint) => stint.endLap)).toEqual([1, 2, 3]);
    expect(generateRacePlanStints(source, 6, 1, 0, () => ({ cliffPct: 98, deadPct: 20 }))?.map((stint) => stint.endLap)).toEqual([2, 4, 6]);
    expect(generateRacePlanStints(source, 101, 0.03, 0.01, thresholds)).toBeNull();
    expect(generateRacePlanStints(source, 12, 0.01, 0.01, thresholds)).toBeNull();
    expect(generateRacePlanStints(source, 12, 1.1, 0, thresholds)).toBeNull();
    const missing = { ...source, tires: source.tires.map((tire) => ({ ...tire, value: null })) as StintSummary["tires"] };
    expect(generateRacePlanStints(missing, 12, 1, 0, thresholds)).toBeNull();
    const zero = { ...source, fuel: { ...source.fuel, value: 0 }, tires: source.tires.map((tire) => ({ ...tire, value: 0 })) as StintSummary["tires"] };
    expect(generateRacePlanStints(zero, 12, 1, 0.1, thresholds)?.map((stint) => ({ end: stint.endLap, fuel: stint.startFuel }))).toEqual([{ end: 12, fuel: 0.1 }]);
  });
  test("LMU lap-distance corrections retain rates while timestamp gaps remain excluded", () => {
    const start = { ...packet(0.8), gameId: "lmu" as const, DistanceTraveled: 16007.048 };
    const end = { ...packet(0.78, 0.108, 2_000), gameId: "lmu" as const, DistanceTraveled: 16004.037 };
    const options = { valid: true, lapTimeSeconds: 60, fuelUnit: "tankFraction" as const, allowContinuousWear: true };
    const measured = aggregateLapMetrics([start, end], options);
    expect(measured.fuelUsed).toBeCloseTo(0.02, 6);
    expect(measured.tireWear[0]).toBeCloseTo(0.008, 6);
    expect(measured.lapTimeSeconds).toBe(60);
    const gap = aggregateLapMetrics([start, { ...end, TimestampMS: 7_000 }], options);
    expect(gap.exclusionReason).toBe("discontinuous-lap");
    expect(gap.fuelUsed).toBeNull();
    expect(gap.tireWear).toEqual([null, null, null, null]);
  });
  test("E1 measures native LMU energy independently, excludes missing/reset/gapped intervals", () => {
    const lmuPacket = (fuel: number, energy: number | undefined, timestamp: number): TelemetryPacket => ({
      ...packet(fuel, 0.1, timestamp), gameId: "lmu", lmu: energy === undefined ? {} as NonNullable<TelemetryPacket["lmu"]> : { virtualEnergy: energy } as NonNullable<TelemetryPacket["lmu"]>,
    });
    const options = { valid: true, lapTimeSeconds: 60, fuelUnit: "tankFraction" as const, allowContinuousWear: true };
    const measured = aggregateLapMetrics([lmuPacket(0.8, 0.9, 1_000), lmuPacket(0.79, 0.8, 2_000)], options);
    expect(measured.fuelUsed).toBeCloseTo(0.01, 6);
    expect(measured.virtualEnergyUsed).toBeCloseTo(0.1, 6);
    expect(aggregateLapMetrics([lmuPacket(0.8, 0.9, 1_000), lmuPacket(0.79, undefined, 1_500), lmuPacket(0.78, 0.7, 2_000)], options).virtualEnergyUsed).toBeNull();
    const reset = aggregateLapMetrics([lmuPacket(0.8, 0.8, 1_000), lmuPacket(0.79, 0.9, 1_500)], options);
    expect(reset.virtualEnergyUsed).toBeNull();
    expect(reset.virtualEnergyExcludedReason).toBe("virtual-energy-reset-or-refill");
    const zero = aggregateLapMetrics([lmuPacket(0.8, 0.7, 1_000), lmuPacket(0.79, 0.7, 2_000)], options);
    expect(zero.virtualEnergyUsed).toBe(0);
    const gap = aggregateLapMetrics([lmuPacket(0.8, 0.9, 1_000), lmuPacket(0.79, 0.8, 7_000)], options);
    expect(gap.virtualEnergyUsed).toBeNull();
    expect(gap.fuelUsed).toBeNull();
  });
  test("E1 accumulation and forks preserve independent energy totals and energy refill is not fuel", () => {
    const lmuPacket = (fuel: number, energy: number, timestamp: number): TelemetryPacket => ({
      ...packet(fuel, 0.1, timestamp), gameId: "lmu", lmu: { virtualEnergy: energy } as NonNullable<TelemetryPacket["lmu"]>,
    });
    const options = { valid: true, lapTimeSeconds: 60, fuelUnit: "tankFraction" as const, allowContinuousWear: true };
    const contribution = aggregateLapMetrics([lmuPacket(0.8, 0.9, 1_000), lmuPacket(0.78, 0.8, 2_000)], options);
    const acc = accumulator(2, 1);
    const first = acc.add(1, contribution);
    expect(first.virtualEnergy).toMatchObject({ eligibleLaps: 1, unit: "energyFraction/lap" });
    expect(first.virtualEnergy?.value).toBeCloseTo(0.1, 6);
    expect(first.fuel.value).toBeCloseTo(0.02, 6);
    const fork = acc.fork();
    const next = fork.add(2, aggregateLapMetrics([lmuPacket(0.78, 0.8, 3_000), lmuPacket(0.77, 0.6, 4_000)], options));
    expect(next.virtualEnergy?.value).toBeCloseTo(0.15, 6);
    expect(next.fuel.value).toBeCloseTo(0.015, 6);
    expect(acc.snapshot().virtualEnergy?.value).toBeCloseTo(0.1, 6);
    expect(strategyContext(lmuPacket(0.8, 0.9, 1_000)).compatibility.virtualEnergySemanticVersion).toContain("virtual-energy-remaining-fraction-v1");
  });
  test("LMU native rain intensity classifies measured weather and splits dry/wet stints", () => {
    const make = (rainIntensity?: number): TelemetryPacket => ({
      ...packet(0.8), gameId: "lmu", lmu: rainIntensity === undefined ? {} as NonNullable<TelemetryPacket["lmu"]> :
        { rainIntensity } as NonNullable<TelemetryPacket["lmu"]>,
    });
    const dry = make(0);
    const wet = make(0.1);
    const missing = make(undefined);
    expect(strategyContext(dry).compatibility.conditions.weather).toBe("dry");
    expect(strategyContext(wet).compatibility.conditions.weather).toBe("wet");
    expect(strategyContext(missing).compatibility.conditions.weather).toBeNull();
    expect(strategyContext(make(1.1)).compatibility.conditions.weather).toBeNull();
    expect(new StrategyBoundaryTracker().observe(dry, wet) & StrategyBoundary.Weather).toBe(StrategyBoundary.Weather);
    expect(new StrategyBoundaryTracker().observe(wet, make(0.2)) & StrategyBoundary.Weather).toBe(0);
  });
  test("LMU energy refills coalesce as energy boundaries without false fuel boundaries", () => {
    const make = (fuel: number, energy: number, timestamp: number): TelemetryPacket => ({
      ...packet(fuel, 0.1, timestamp), gameId: "lmu", lmu: { virtualEnergy: energy } as NonNullable<TelemetryPacket["lmu"]>,
    });
    const tracker = new StrategyBoundaryTracker();
    const first = make(0.8, 0.7, 1_000);
    const refill = make(0.8, 0.8, 1_100);
    const continued = make(0.8, 0.9, 1_200);
    expect(tracker.observe(first, refill) & StrategyBoundary.Energy).toBe(StrategyBoundary.Energy);
    expect(tracker.observe(refill, continued) & StrategyBoundary.Energy).toBe(0);
    expect(tracker.observe(continued, make(0.79, 0.89, 1_300)) & StrategyBoundary.Energy).toBe(0);
    expect(strategyContext(first).compatibility.virtualEnergySemanticVersion).not.toBeNull();
    expect(strategyContext(packet(0.8)).compatibility.virtualEnergySemanticVersion).toBeNull();
  });
  test("LMU energy counts invalid laps but respects service and pit exclusions", () => {
    const make = (fuel: number, energy: number, timestamp: number, inPits = false): TelemetryPacket => ({
      ...packet(fuel, 0.1, timestamp), gameId: "lmu", lmu: { virtualEnergy: energy, inPits } as NonNullable<TelemetryPacket["lmu"]>,
    });
    const options = { lapTimeSeconds: 2, fuelUnit: "tankFraction" as const, allowContinuousWear: true };
    const start = make(0.8, 0.9, 1_000);
    const end = make(0.78, 0.8, 2_000);
    const invalid = aggregateLapMetrics([start, end], { ...options, valid: false });
    expect(invalid.virtualEnergyUsed).toBeCloseTo(0.1, 6);
    expect(invalid.virtualEnergyExcludedReason).toBeNull();
    expect(invalid.fuelUsed).toBeCloseTo(0.02, 6);
    expect(invalid.lapTimeSeconds).toBeNull();
    expect(invalid.measuredFuelUsed).toBeCloseTo(0.02, 6);
    const service = aggregateLapMetrics([start, end], { ...options, valid: true, serviceBoundary: true });
    expect(service.virtualEnergyUsed).toBeNull();
    expect(service.virtualEnergyExcludedReason).toBe("service-boundary");
    expect(service.measuredFuelUsed).toBeCloseTo(0.02, 6);
    const pit = aggregateLapMetrics([start, make(0.79, 0.85, 1_500, true), end], { ...options, valid: true });
    expect(pit.virtualEnergyUsed).toBeNull();
    expect(pit.virtualEnergyExcludedReason).not.toBeNull();
  });
  test("C6 finish-line context closes the native interval without admitting mixed-lap samples", () => {
    const start = packet(0.8);
    const middle = packet(0.79, 0.104, 1_500);
    const finish = packet(0.78, 0.108, 2_000, 2);
    start.CurrentLap = 59;
    middle.CurrentLap = 59.5;
    finish.CurrentLap = 0;
    const options = { valid: true, lapTimeSeconds: 60, fuelUnit: "tankFraction" as const, allowContinuousWear: true };
    const completed = aggregateLapMetrics([start, middle, finish], options);
    expect(completed.fuelUsed).toBeCloseTo(0.02, 6);
    expect(completed.tireWear[0]).toBeCloseTo(0.008, 6);
    const mixed = aggregateLapMetrics([start, middle, finish, packet(0.77, 0.112, 2_500, 2)], options);
    expect(mixed.fuelUsed).toBeNull();
    expect(mixed.tireWear).toEqual([null, null, null, null]);
  });
  test("C6 measured fuel excludes both sides of a foreign identity interval", () => {
    const foreign = packet(0.9, 0.104, 1_500);
    foreign.carId = "639";
    const mixed = aggregateLapMetrics([packet(0.8), foreign, packet(0.7, 0.108, 2_000)], { valid: true, lapTimeSeconds: 60, fuelUnit: "tankFraction", allowContinuousWear: true });
    expect(mixed.fuelUsed).toBeNull();
    expect(mixed.measuredFuelUsed).toBeNull();
    expect(mixed.fuelCoverage).toBe("unavailable");
  });
});
