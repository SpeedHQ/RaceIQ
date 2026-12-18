import type { GameId } from "@raceiq/shared/games/ids";
import type { CompatibilityContext, FourWheels, MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { STRATEGY_ALGORITHM_VERSION, type LapMetricContribution } from "./lap-metrics";

export interface StintIdentity {
  id: string; sessionId: number; driverKey: string; ordinal: number; gameId: GameId; trackId: string; carId: string;
  pi: number | null; compounds: FourWheels<string | null>; compatibility: CompatibilityContext;
  fuelUnit: "L" | "tankFraction"; startedAt: string;
}
export interface StrategyTotals {
  fuel: number; fuelCount: number; tire0: number; tire1: number; tire2: number; tire3: number;
  tireCounts: FourWheels<number>; measuredFuel: number; measuredLaps: number; completeFuelLaps: number; pace: number; paceCount: number;
  virtualEnergy: number; virtualEnergyCount: number;
}
type RateStatistics = { p50: number | null; p95: number | null };
const TIRE_KEYS = ["tire0", "tire1", "tire2", "tire3"] as const;
/** Keeps the most recent `size` samples for rolling rates. */
function pushRolling(samples: number[], value: number, size: number): void {
  samples.push(value);
  if (samples.length > size) samples.shift();
}
function currentStintRate(sum: number, count: number, unit: MetricRate["unit"], reason: string | null | undefined): MetricRate {
  if (!count) return { value: null, unit, eligibleLaps: 0, source: null, provisional: false, unavailableReason: reason ?? "no-current-samples" };
  return { value: sum / count, unit, eligibleLaps: count, source: "current-stint", provisional: false, unavailableReason: null };
}
function insertSample(samples: number[], value: number): void {
  let low = 0, high = samples.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (samples[middle]! < value) low = middle + 1;
    else high = middle;
  }
  samples.splice(low, 0, value);
}
/** Nearest-rank percentile over the already-sorted population. */
function statistics(samples: number[]): RateStatistics {
  const percentile = (fraction: number) =>
    samples.length === 0 ? null : samples[Math.min(samples.length - 1, Math.max(0, Math.ceil(fraction * samples.length) - 1))]!;
  return { p50: percentile(0.5), p95: percentile(0.95) };
}
export class StintMetricAccumulator {
  private summary: StintSummary;
  private sums: StrategyTotals = { fuel: 0, fuelCount: 0, tire0: 0, tire1: 0, tire2: 0, tire3: 0, tireCounts: [0, 0, 0, 0], measuredFuel: 0, measuredLaps: 0, completeFuelLaps: 0, pace: 0, paceCount: 0, virtualEnergy: 0, virtualEnergyCount: 0 };
  private fuelSamples: number[] = [];
  private energySamples: number[] = [];
  private tireSamples: FourWheels<number[]> = [[], [], [], []];
  private fuelPopulation: number[] = [];
  private tirePopulations: FourWheels<number[]> = [[], [], [], []];
  private coldFuelPopulation: number[] = [];
  private coldTirePopulations: FourWheels<number[]> = [[], [], [], []];
  private coldLaps = 0;
  private exclusions = new Map<string, number>();
  constructor(identity: StintIdentity) {
    const unavailable = (unit: MetricRate["unit"]): MetricRate => ({ value: null, unit, eligibleLaps: 0, source: null, provisional: false, unavailableReason: "no-current-samples" });
    this.summary = { ...identity, status: "active", endedAt: null, firstLapNumber: null, lastLapNumber: null,
      boundary: { reason: "session-start", confidence: "unknown" }, completedLaps: 0,
      fuel: unavailable(identity.fuelUnit === "L" ? "L/lap" : "tankFraction/lap"),
      tires: [unavailable("wearFraction/lap"), unavailable("wearFraction/lap"), unavailable("wearFraction/lap"), unavailable("wearFraction/lap")],
      virtualEnergy: unavailable("energyFraction/lap"),
      measuredFuelUsed: null, fuelCoverage: "unavailable", averageLapSeconds: null, paceLaps: 0,
      rateStatistics: { fuel: statistics(this.fuelPopulation), tires: this.tirePopulations.map(statistics) as FourWheels<RateStatistics> },
      coldRateStatistics: statistics(this.coldFuelPopulation), coldTireRateStatistics: this.coldTirePopulations.map(statistics) as FourWheels<RateStatistics>, coldLaps: 0,
      exclusions: [], algorithmVersion: STRATEGY_ALGORITHM_VERSION, revision: 0 };
  }
  snapshot(): StintSummary { return structuredClone(this.summary); }
  fork(): StintMetricAccumulator {
    const copy = Object.create(StintMetricAccumulator.prototype) as StintMetricAccumulator;
    copy.summary = structuredClone(this.summary);
    copy.sums = structuredClone(this.sums);
    copy.fuelSamples = [...this.fuelSamples];
    copy.tireSamples = this.tireSamples.map((samples) => [...samples]) as FourWheels<number[]>;
    copy.fuelPopulation = [...this.fuelPopulation];
    copy.tirePopulations = this.tirePopulations.map((samples) => [...samples]) as FourWheels<number[]>;
    copy.coldFuelPopulation = [...this.coldFuelPopulation];
    copy.coldTirePopulations = this.coldTirePopulations.map((samples) => [...samples]) as FourWheels<number[]>;
    copy.coldLaps = this.coldLaps;
    copy.exclusions = new Map(this.exclusions);
    copy.energySamples = [...this.energySamples];
    return copy;
  }
  totals(): StrategyTotals { return structuredClone(this.sums); }
  close(reason: string, confidence: StintSummary["boundary"]["confidence"], endedAt: string, interrupted = false): StintSummary {
    this.summary.status = interrupted ? "interrupted" : "completed";
    this.summary.endedAt = endedAt;
    this.summary.boundary = { reason, confidence };
    this.summary.revision++;
    return this.snapshot();
  }
  rollingRates(): { fuel: MetricRate; tires: FourWheels<MetricRate>; virtualEnergy: MetricRate } {
    const rate = (samples: number[], metric: MetricRate): MetricRate => ({ ...metric, value: samples.length ? samples.reduce((sum, sample) => sum + sample, 0) / samples.length : null, eligibleLaps: samples.length });
    return { fuel: rate(this.fuelSamples, this.summary.fuel), tires: [rate(this.tireSamples[0], this.summary.tires[0]), rate(this.tireSamples[1], this.summary.tires[1]), rate(this.tireSamples[2], this.summary.tires[2]), rate(this.tireSamples[3], this.summary.tires[3])], virtualEnergy: rate(this.energySamples, this.summary.virtualEnergy!) };
  }
  add(lapNumber: number, metrics: LapMetricContribution): StintSummary {
    this.summary.completedLaps++;
    this.summary.firstLapNumber ??= lapNumber;
    this.summary.lastLapNumber = lapNumber;
    const cold = metrics.thermalState === "cold";
    if (cold) this.coldLaps++;
    if (metrics.fuelUsed != null) this.addFuel(metrics.fuelUsed, cold);
    if (metrics.virtualEnergyUsed != null) {
      this.sums.virtualEnergy += metrics.virtualEnergyUsed; this.sums.virtualEnergyCount++;
      pushRolling(this.energySamples, metrics.virtualEnergyUsed, 5);
    }
    if (metrics.measuredFuelUsed != null) { this.sums.measuredFuel += metrics.measuredFuelUsed; this.sums.measuredLaps++; }
    if (metrics.fuelCoverage === "complete") this.sums.completeFuelLaps++;
    for (let wheel = 0; wheel < 4; wheel++) this.addTire(wheel, metrics, cold);
    this.note(metrics.virtualEnergyExcludedReason ?? null);
    this.note(metrics.fuelExcludedReason);
    this.note(metrics.exclusionReason);
    if (metrics.lapTimeSeconds != null) { this.sums.pace += metrics.lapTimeSeconds; this.sums.paceCount++; }
    this.publish(metrics);
    return this.snapshot();
  }
  private note(reason: string | null): void {
    if (reason) this.exclusions.set(reason, (this.exclusions.get(reason) ?? 0) + 1);
  }
  private addFuel(value: number, cold: boolean): void {
    if (cold) {
      insertSample(this.coldFuelPopulation, value);
      return;
    }
    this.sums.fuel += value; this.sums.fuelCount++;
    pushRolling(this.fuelSamples, value, 5);
    insertSample(this.fuelPopulation, value);
  }
  private addTire(wheel: number, metrics: LapMetricContribution, cold: boolean): void {
    const value = metrics.tireWear[wheel];
    if (value != null && cold) insertSample(this.coldTirePopulations[wheel], value);
    else if (value != null) {
      this.sums[TIRE_KEYS[wheel]] += value; this.sums.tireCounts[wheel]++;
      pushRolling(this.tireSamples[wheel], value, 3);
      insertSample(this.tirePopulations[wheel], value);
    }
    this.note(metrics.tireExcludedReasons[wheel]);
    this.summary.tires[wheel] = currentStintRate(this.sums[TIRE_KEYS[wheel]], this.sums.tireCounts[wheel], "wearFraction/lap", metrics.tireExcludedReasons[wheel]);
  }
  private fuelCoverage(): StintSummary["fuelCoverage"] {
    if (!this.sums.measuredLaps) return "unavailable";
    return this.sums.completeFuelLaps === this.summary.completedLaps ? "complete" : "partial";
  }
  private publish(metrics: LapMetricContribution): void {
    const sums = this.sums;
    this.summary.fuel = currentStintRate(sums.fuel, sums.fuelCount, this.summary.fuel.unit, metrics.fuelExcludedReason);
    this.summary.measuredFuelUsed = sums.measuredLaps ? sums.measuredFuel : null;
    this.summary.fuelCoverage = this.fuelCoverage();
    this.summary.virtualEnergy = currentStintRate(sums.virtualEnergy, sums.virtualEnergyCount, "energyFraction/lap", metrics.virtualEnergyExcludedReason);
    this.summary.averageLapSeconds = sums.paceCount ? sums.pace / sums.paceCount : null;
    this.summary.paceLaps = sums.paceCount;
    this.summary.exclusions = [...this.exclusions].map(([reason, count]) => ({ reason, count }));
    this.summary.revision++;
    this.summary.rateStatistics = { fuel: statistics(this.fuelPopulation), tires: this.tirePopulations.map(statistics) as FourWheels<RateStatistics> };
    this.summary.coldRateStatistics = statistics(this.coldFuelPopulation);
    this.summary.coldTireRateStatistics = this.coldTirePopulations.map(statistics) as FourWheels<RateStatistics>;
    this.summary.coldLaps = this.coldLaps;
  }
}
export function rebuildStintSummary(identity: StintIdentity, contributions: readonly { lapNumber: number; metrics: LapMetricContribution }[]): StintSummary {
  const accumulator = new StintMetricAccumulator(identity);
  for (const contribution of contributions) accumulator.add(contribution.lapNumber, contribution.metrics);
  return accumulator.snapshot();
}
