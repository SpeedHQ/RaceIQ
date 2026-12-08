import { client } from "@raceiq/backend-core/db/index";
import type { GameId } from "@raceiq/shared/games/ids";

export interface ActivePlanFuelReserve { fuelReserve: number; fuelUnit: "L" | "tankFraction" }

/** Fuel the active plan for this game/car/track keeps untouched, so live laps-remaining matches the plan. */
export async function getActivePlanFuelReserve(scope: { gameId: GameId; carId: string; trackId: string; pi: number | null }): Promise<ActivePlanFuelReserve | null> {
  const result = await client.execute({
    sql: `SELECT p.pi, p.payload FROM active_race_plans a JOIN race_plans p ON p.id = a.plan_id
      WHERE a.game_id = ? AND a.car_id = ? AND a.track_id = ?`,
    args: [scope.gameId, scope.carId, scope.trackId],
  });
  const row = result.rows[0];
  if (!row) return null;
  if (scope.gameId === "fm-2023" && (row.pi == null ? null : Number(row.pi)) !== scope.pi) return null;
  const plan = JSON.parse(String(row.payload)) as { fuelUnit?: unknown; generation?: { fuelReserve?: unknown } | null };
  const reserve = plan.generation?.fuelReserve;
  if (typeof reserve !== "number" || !Number.isFinite(reserve) || reserve < 0) return null;
  if (plan.fuelUnit !== "L" && plan.fuelUnit !== "tankFraction") return null;
  return { fuelReserve: reserve, fuelUnit: plan.fuelUnit };
}
