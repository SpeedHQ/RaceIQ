import type { RacePlanBaseline, RacePlanStintInput } from "@raceiq/shared/racing/strategy/race-plan";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { reportsTireCompounds, supportsRaceRefueling } from "./race-rules";
import { planningRate } from "./planning-rate";

type PlanSource = StintSummary | RacePlanBaseline;

const wholeLaps = (value: number) => Math.floor(value + Number.EPSILON * Math.max(1, Math.abs(value)) * 4);

function generationInputsValid(totalLaps: number, capacity: number, reserve: number, fuelUnit: PlanSource["fuelUnit"], energyReserveFraction: number): boolean {
  if (!Number.isInteger(totalLaps) || totalLaps < 1 || totalLaps > 10_000) return false;
  if (!Number.isFinite(capacity) || capacity <= 0 || !Number.isFinite(reserve) || reserve < 0 || reserve >= capacity) return false;
  if (fuelUnit === "tankFraction" && capacity > 1) return false;
  return Number.isFinite(energyReserveFraction) && energyReserveFraction >= 0 && energyReserveFraction < 1;
}

function usableRate(rate: MetricRate, unit: MetricRate["unit"]): rate is MetricRate & { value: number } {
  return rate.value != null && Number.isFinite(rate.value) && rate.value >= 0 && rate.eligibleLaps >= 1 && rate.unit === unit;
}

/** Laps one full energy allocation lasts; null when LMU energy evidence is unusable. */
function energyLapLimit(source: PlanSource, energyReserveFraction: number, safetyMarginFraction: number): number | null {
  if (source.gameId !== "lmu") return Infinity;
  const energy = source.virtualEnergy;
  if (!energy || !usableRate(energy, "energyFraction/lap")) return null;
  const rate = planningRate(source, "energy", safetyMarginFraction) ?? energy.value;
  return rate > 0 ? wholeLaps((1 - energyReserveFraction) / rate) : Infinity;
}

/** Laps until the first tire reaches its cliff; null when any wheel lacks usable evidence. */
function tireLapLimit(source: PlanSource, thresholds: (compound: string) => TireThresholds, safetyMarginFraction: number): number | null {
  let limit = Infinity;
  for (let wheel = 0; wheel < 4; wheel++) {
    const rate = source.tires[wheel]!;
    const compound = source.compounds[wheel];
    if (!usableRate(rate, "wearFraction/lap") || compound == null && reportsTireCompounds(source.gameId)) return null;
    const { cliffPct } = thresholds(compound ?? "default");
    if (!Number.isFinite(cliffPct) || cliffPct < 0 || cliffPct >= 100) return null;
    const planned = planningRate(source, wheel as 0 | 1 | 2 | 3, safetyMarginFraction) ?? rate.value;
    if (planned > 0) limit = Math.min(limit, wholeLaps((1 - cliffPct / 100) / planned));
  }
  return limit;
}

function sourceReferences(source: PlanSource): Pick<RacePlanStintInput, "sourceSessionId" | "sourceStintId" | "sourceStints"> {
  return { sourceSessionId: "sessionId" in source ? source.sessionId : null,
    sourceStintId: "id" in source ? source.id : null,
    ...("sources" in source ? { sourceStints: source.sources.map(({ sessionId, id }) => ({ sessionId, stintId: id })) } : {}) };
}

/** Drivers set fuel in 0.1 L or 0.1 % steps; rounding up keeps the planned reserve. */
function loadableFuel(value: number, unit: PlanSource["fuelUnit"], capacity: number): number {
  const stepsPerUnit = unit === "L" ? 10 : 1000;
  return Math.min(capacity, Math.ceil(value * stepsPerUnit - 1e-9) / stepsPerUnit);
}

function splitStints(source: PlanSource, fuelRate: number, totalLaps: number, stintLaps: number, capacity: number, reserve: number): RacePlanStintInput[] {
  const supportsRefueling = supportsRaceRefueling(source.gameId);
  const stints: RacePlanStintInput[] = [];
  const count = Math.ceil(totalLaps / stintLaps);
  const shortest = Math.floor(totalLaps / count);
  const longer = totalLaps % count;
  let start = 0;
  let cumulativeFuel = 0;
  for (let index = 0; index < count; index++) {
    const endLap = start + shortest + (index < longer ? 1 : 0);
    stints.push({ endLap, startFuel: supportsRefueling ? loadableFuel((endLap - start) * fuelRate + reserve, source.fuelUnit, capacity) : capacity - cumulativeFuel,
      compounds: [...source.compounds], ...sourceReferences(source) });
    cumulativeFuel += (endLap - start) * fuelRate;
    start = endLap;
  }
  return stints;
}

/** Minimum-stop proposal respecting the game's refueling rule and measured resource limits. */
export function generateRacePlanStints(source: PlanSource, totalLaps: number, capacity: number, reserve: number,
  thresholds: (compound: string) => TireThresholds, energyReserveFraction = 0, safetyMarginFraction = 0): RacePlanStintInput[] | null {
  const fuel = source.fuel;
  if (!generationInputsValid(totalLaps, capacity, reserve, source.fuelUnit, energyReserveFraction)) return null;
  if (!usableRate(fuel, source.fuelUnit === "L" ? "L/lap" : "tankFraction/lap")) return null;
  const fuelRate = planningRate(source, "fuel", safetyMarginFraction) ?? fuel.value;
  const supportsRefueling = supportsRaceRefueling(source.gameId);
  const initialFuelDemand = fuelRate * totalLaps + reserve;
  const fuelTolerance = Number.EPSILON * Math.max(1, Math.abs(initialFuelDemand), Math.abs(capacity)) * 4;
  if (!supportsRefueling && initialFuelDemand - capacity > fuelTolerance) return null;
  const fuelLaps = fuelRate === 0 || !supportsRefueling ? totalLaps : Math.min(totalLaps, wholeLaps((capacity - reserve) / fuelRate));
  const energyLaps = energyLapLimit(source, energyReserveFraction, safetyMarginFraction);
  const tireLaps = tireLapLimit(source, thresholds, safetyMarginFraction);
  if (energyLaps === null || tireLaps === null) return null;
  const stintLaps = Math.min(fuelLaps, energyLaps, tireLaps);
  if (stintLaps < 1 || Math.ceil(totalLaps / stintLaps) > 100) return null;
  return splitStints(source, fuelRate, totalLaps, stintLaps, capacity, reserve);
}
