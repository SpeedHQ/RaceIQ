import type { RacePlan, RacePlanSummary } from "@raceiq/shared/racing/strategy/race-plan";

export const emptyPaceEvidence = {
  cells: [],
  pitTime: { inLapLossSeconds: 0, outLapLossSeconds: 0, laneLossSeconds: 20, serviceBaseSeconds: 5, fuelSecondsPerUnit: 0, tyreChangeSeconds: 0, energySecondsPerFraction: 0, serviceComposition: "sum", standardError: 0, stops: 0, source: "settings" },
  asOf: "2026-12-01T18:30:00.000Z",
  backfill: { pending: 0, done: true },
};

export function summaryOf(plan: RacePlan): RacePlanSummary {
  return {
    id: plan.id, name: plan.name, gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, pi: plan.pi,
    totalLaps: plan.totalLaps, stintCount: plan.stints.length, weather: plan.weather ?? "any", createdAt: plan.createdAt, updatedAt: plan.updatedAt,
  };
}
