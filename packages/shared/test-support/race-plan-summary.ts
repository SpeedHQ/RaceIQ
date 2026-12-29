import type { RacePlan, RacePlanSummary } from "../racing/strategy/race-plan";

export function racePlanSummary(plan: RacePlan): RacePlanSummary {
  return {
    id: plan.id, name: plan.name, gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, pi: plan.pi,
    totalLaps: plan.totalLaps, stintCount: plan.stints.length, weather: plan.weather ?? "any", createdAt: plan.createdAt, updatedAt: plan.updatedAt,
  };
}
