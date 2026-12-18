import type { GameId } from "@raceiq/shared/games/ids";
import type { RacePlan, RacePlanBaseline, RacePlanInput, RacePlanStintInput } from "@raceiq/race-strategy-core/contracts/race-plan";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";

type PlanIdentity = Pick<RacePlanInput, "gameId" | "carId" | "trackId" | "pi">;

export function isRacePlanApplicable(plan: RacePlan | null, identity: { gameId: GameId; carId: string | null; trackId: string | null; pi: number | null }): plan is RacePlan {
  return plan != null && identity.carId != null && identity.trackId != null &&
    plan.gameId === identity.gameId && plan.carId === identity.carId && plan.trackId === identity.trackId &&
    (identity.gameId !== "fm-2023" || identity.pi != null && plan.pi === identity.pi);
}

export function racePlanProgress(plan: RacePlan, currentLap: number | null) {
  const validLap = currentLap != null && Number.isFinite(currentLap) && currentLap >= 1;
  const index = validLap ? plan.stints.findIndex((stint) => currentLap <= stint.endLap) : -1;
  return { index, currentStint: plan.stints[index] ?? null, nextStint: index >= 0 ? plan.stints[index + 1] ?? null : null, finished: validLap && currentLap > plan.totalLaps };
}

type PlanEvidence = StintSummary | RacePlanBaseline;
type ProjectionPlan = PlanIdentity & Pick<RacePlanInput, "fuelUnit">;

function evidenceMatchesPlan(evidence: PlanEvidence | null, plan: ProjectionPlan): evidence is PlanEvidence {
  if (evidence == null || evidence.gameId !== plan.gameId || evidence.carId !== plan.carId || evidence.trackId !== plan.trackId) return false;
  return plan.gameId !== "fm-2023" || evidence.pi === plan.pi;
}

function measuredRate(rate: MetricRate | null | undefined, unit: MetricRate["unit"]): number | null {
  if (rate?.unit !== unit || rate.eligibleLaps <= 0 || rate.value == null) return null;
  return Number.isFinite(rate.value) && rate.value >= 0 ? rate.value : null;
}

function fuelRate(evidence: PlanEvidence, plan: ProjectionPlan): number | null {
  const expectedUnit = plan.fuelUnit === "L" ? "L/lap" : "tankFraction/lap";
  if (evidence.fuelUnit !== plan.fuelUnit || evidence.fuel.unit !== expectedUnit || evidence.compatibility.fuelSemanticVersion == null) return null;
  const rate = evidence.fuel.value;
  return rate != null && rate >= 0 && Number.isFinite(rate) ? rate : null;
}

function energyRate(evidence: PlanEvidence, plan: ProjectionPlan, stint: RacePlanStintInput): number | null {
  if (plan.gameId !== "lmu" || evidence.compatibility.virtualEnergySemanticVersion == null) return null;
  if (!stint.compounds.every((compound, index) => compound === evidence.compounds[index])) return null;
  return measuredRate(evidence.virtualEnergy, "energyFraction/lap");
}

function knownCompound(compound: string | null): boolean {
  const key = compound?.trim().toLowerCase();
  return key != null && key !== "" && key !== "default" && key !== "unknown";
}

function tireWearRate(evidence: PlanEvidence, compound: string | null, index: number): number | null {
  if (!knownCompound(compound) || compound !== evidence.compounds[index] || evidence.compatibility.tireSemanticVersions[index] == null) return null;
  const tire = evidence.tires[index];
  if (!("sources" in evidence) && tire?.source == null) return null;
  return measuredRate(tire, "wearFraction/lap");
}

export interface TireForecast {
  health: number | null;
  cliffPct: number;
  deadPct: number;
  cliffLaps: number | null;
  deadLaps: number | null;
  zeroWear: boolean;
}

export interface StintForecast {
  laps: number;
  consumed: number | null;
  fuelEnd: number | null;
  fuelWarning: boolean;
  virtualEnergyUsed: number | null;
  tires: TireForecast[];
  tiresFresh: boolean;
}

type Wear = number | null;

function projectTire(compound: string | null, rate: Wear, startWear: Wear, laps: number, thresholds: (compound: string) => TireThresholds): TireForecast {
  const limit = thresholds(compound ?? "default");
  const lapsTo = (pct: number) => rate != null && rate > 0 && startWear != null ? Math.max(0, (1 - pct / 100 - startWear) / rate) : null;
  return {
    health: rate != null && startWear != null && laps > 0 ? Math.max(0, Math.min(100, 100 * (1 - startWear - rate * laps))) : null,
    cliffPct: limit.cliffPct,
    deadPct: limit.deadPct,
    cliffLaps: lapsTo(limit.cliffPct),
    deadLaps: lapsTo(limit.deadPct),
    zeroWear: rate === 0,
  };
}

interface ProjectedStint { forecast: StintForecast; endWear: Wear[] }

function projectTires(stint: RacePlanStintInput, matched: PlanEvidence | null, startWear: Wear[] | null, laps: number, thresholds: (compound: string) => TireThresholds) {
  const rates = stint.compounds.map((compound, index) => matched ? tireWearRate(matched, compound, index) : null);
  const starts = stint.compounds.map((_, index) => startWear ? startWear[index] ?? null : 0);
  const tires = stint.compounds.map((compound, index) => projectTire(compound, rates[index]!, starts[index]!, laps, thresholds));
  const endWear = rates.map((rate, index) => rate != null && starts[index] != null ? starts[index]! + rate * Math.max(0, laps) : null);
  return { tires, endWear };
}

function projectUsage(stint: RacePlanStintInput, matched: PlanEvidence | null, plan: ProjectionPlan, laps: number) {
  const fuel = matched ? fuelRate(matched, plan) : null;
  const consumed = fuel != null && laps > 0 ? fuel * laps : null;
  const fuelEnd = consumed != null && stint.startFuel != null ? stint.startFuel - consumed : null;
  const energy = matched ? energyRate(matched, plan, stint) : null;
  const virtualEnergyUsed = energy != null && laps > 0 ? energy * laps : null;
  return { consumed, fuelEnd, virtualEnergyUsed };
}

function projectStint(stint: RacePlanStintInput, previousEnd: number, plan: ProjectionPlan, evidence: PlanEvidence | null, startWear: Wear[] | null, fuelReserve: number, thresholds: (compound: string) => TireThresholds): ProjectedStint {
  const laps = stint.endLap - previousEnd;
  const matched = evidenceMatchesPlan(evidence, plan) ? evidence : null;
  const { consumed, fuelEnd, virtualEnergyUsed } = projectUsage(stint, matched, plan, laps);
  const { tires, endWear } = projectTires(stint, matched, startWear, laps, thresholds);
  return { forecast: { laps, consumed, fuelEnd, fuelWarning: fuelEnd != null && fuelEnd < fuelReserve, virtualEnergyUsed, tires, tiresFresh: startWear == null }, endWear };
}

export function projectRacePlanStint(stint: RacePlanStintInput, previousEnd: number, plan: ProjectionPlan, evidence: PlanEvidence | null, thresholds: (compound: string) => TireThresholds): StintForecast {
  return projectStint(stint, previousEnd, plan, evidence, null, 0, thresholds).forecast;
}

export function planRefuelAtStop(plan: RacePlan, stintIndex: number): number | null {
  const stint = plan.stints[stintIndex];
  const next = plan.stints[stintIndex + 1];
  if (!stint || !next || stint.startFuel == null || next.startFuel == null) return null;
  const previousEnd = stintIndex === 0 ? 0 : plan.stints[stintIndex - 1]?.endLap ?? 0;
  const evidence = stint.evidence ?? stint.baseline ?? null;
  const matched = evidenceMatchesPlan(evidence, plan) ? evidence : null;
  const fuelEnd = projectUsage(stint, matched, plan, stint.endLap - previousEnd).fuelEnd;
  return fuelEnd == null ? null : Math.max(0, next.startFuel - fuelEnd);
}

type ProjectedPlan = ProjectionPlan & { stints: readonly RacePlanStintInput[]; generation?: { fuelReserve: number } | null };

export function projectRacePlan(plan: ProjectedPlan, evidenceFor: (stint: RacePlanStintInput, index: number) => PlanEvidence | null, thresholds: (compound: string) => TireThresholds): StintForecast[] {
  const fuelReserve = plan.generation?.fuelReserve ?? 0;
  const forecasts: StintForecast[] = [];
  let previous: ProjectedStint | null = null;
  let previousStint: RacePlanStintInput | null = null;
  plan.stints.forEach((stint, index) => {
    const carried = index > 0 && stint.changeTires === false && previous != null && previousStint != null;
    const startWear = carried ? stint.compounds.map((compound, wheel) => compound === previousStint!.compounds[wheel] ? previous!.endWear[wheel] ?? null : null) : null;
    const projected = projectStint(stint, previousStint?.endLap ?? 0, plan, evidenceFor(stint, index), startWear, fuelReserve, thresholds);
    forecasts.push(projected.forecast);
    previous = projected;
    previousStint = stint;
  });
  return forecasts;
}
