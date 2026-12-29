import { getTireThresholdOverrides } from "@raceiq/runtime-config/settings";
import { RacePlanGenerationSchema, type RacePlanBaseline, type RacePlanGeneration, type RacePlanInput } from "@raceiq/shared/racing/strategy/race-plan";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import type { SimulationResult } from "../contracts/draft-ops";
import { generateRacePlanStints } from "../contracts/generate-race-plan";
import { planningRate } from "../contracts/planning-rate";
import { getRacePlanGenerationEvidence } from "./race-plan-queries";

export type PlanEvidenceLoader = (draft: Pick<RacePlanInput, "gameId" | "carId" | "trackId" | "weather">) => Promise<RacePlanBaseline | null>;

export const loadPlanEvidence: PlanEvidenceLoader = (draft) =>
  getRacePlanGenerationEvidence({ gameId: draft.gameId, carId: draft.carId, trackId: draft.trackId, weather: draft.weather ?? "any" });

/**
 * Runs the same deterministic generator as the planner's Generate action against the
 * draft's combo evidence; laps comes from the draft unless a lap-count race overrides it.
 */
export async function simulateRacePlan(draft: RacePlanInput, generation: RacePlanGeneration, totalLaps: number | undefined, loadEvidence: PlanEvidenceLoader = loadPlanEvidence): Promise<SimulationResult> {
  const parsed = RacePlanGenerationSchema.safeParse(generation);
  if (!parsed.success) return { ok: false, reason: "invalid-input", message: "Generation needs fuelCapacity, fuelReserve below capacity and energyReserveFraction in [0, 1)" };
  if (draft.fuelUnit === "tankFraction" && parsed.data.fuelCapacity > 1) return { ok: false, reason: "invalid-input", message: "This plan uses tank fractions; fuelCapacity must be at most 1" };
  if (totalLaps !== undefined && draft.raceLength?.mode === "time") return { ok: false, reason: "invalid-input", message: "Timed races derive total laps from duration" };
  const baseline = await loadEvidence(draft);
  if (!baseline) return { ok: false, reason: "evidence-unavailable", message: "No completed stints with measured fuel, tire wear and pace for this car, track and weather" };
  const laps = totalLaps ?? draft.totalLaps;
  const thresholds = (compound: string) => getTireThresholds(getTireThresholdOverrides(), draft.gameId, compound);
  const stints = generateRacePlanStints(baseline, laps, parsed.data.fuelCapacity, parsed.data.fuelReserve, thresholds, parsed.data.energyReserveFraction, parsed.data.safetyMarginFraction);
  if (!stints) return { ok: false, reason: "infeasible", message: "No stint layout fits: fuel, energy or tire life is too short for these settings" };
  return { ok: true, generation: parsed.data, totalLaps: laps, stints, baseline };
}

/** Per-lap rates the generator sized stints on, so the model quotes the engine's figures. */
export function planningRates(baseline: RacePlanBaseline, safetyMarginFraction = 0) {
  return {
    fuelPerLap: planningRate(baseline, "fuel", safetyMarginFraction),
    tireWearPerLap: ([0, 1, 2, 3] as const).map((wheel) => planningRate(baseline, wheel, safetyMarginFraction)),
    averageLapSeconds: baseline.averageLapSeconds,
  };
}
