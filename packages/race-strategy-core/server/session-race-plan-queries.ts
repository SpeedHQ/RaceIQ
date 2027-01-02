import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { client } from "@raceiq/db";
import type { GameId } from "@raceiq/shared/games/ids";
import { RacePlanSchema, type RacePlan, type SessionRaceStrategy } from "@raceiq/shared/racing/strategy/race-plan";

interface SessionRacePlanScope {
  sessionId: number;
  driverKey: string;
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
}

function parsePlan(payload: unknown): RacePlan {
  return RacePlanSchema.parse(JSON.parse(String(payload)));
}

function planApplies(plan: RacePlan, scope: Omit<SessionRacePlanScope, "sessionId" | "driverKey">): boolean {
  return plan.gameId === scope.gameId && plan.carId === scope.carId && plan.trackId === scope.trackId
    && (scope.gameId !== "fm-2023" || (scope.pi !== null && plan.pi === scope.pi));
}

export async function loadActiveRacePlan(scope: Pick<SessionRacePlanScope, "gameId" | "carId" | "trackId">): Promise<RacePlan | null> {
  const active = await client.execute({
    sql: `SELECT p.payload FROM active_race_plans a JOIN race_plans p ON p.id = a.plan_id
      WHERE a.game_id = ? AND a.car_id = ? AND a.track_id = ?`,
    args: [scope.gameId, scope.carId, scope.trackId],
  });
  const row = active.rows[0];
  return row ? parsePlan(row.payload) : null;
}

/** Snapshots the active plan only when one is selected for this session's car/track. */
export async function captureSessionRacePlan(scope: SessionRacePlanScope): Promise<boolean> {
  if (!featureFlags().racePlanner) return false;
  const plan = await loadActiveRacePlan(scope);
  if (!plan || !planApplies(plan, scope)) return false;
  const inserted = await client.execute({
    sql: `INSERT INTO session_race_plans(session_id, plan_id, driver_key, captured_at, payload)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET plan_id=excluded.plan_id, driver_key=excluded.driver_key, captured_at=excluded.captured_at, payload=excluded.payload
      WHERE json_extract(session_race_plans.payload, '$.origin') = 'auto'`,
    args: [scope.sessionId, plan.id, scope.driverKey, new Date().toISOString(), JSON.stringify(plan)],
  });
  return inserted.rowsAffected === 1;
}

export async function getSessionRaceStrategy(sessionId: number): Promise<SessionRaceStrategy | null> {
  const result = await client.execute({
    sql: "SELECT driver_key, payload FROM session_race_plans WHERE session_id = ?",
    args: [sessionId],
  });
  const row = result.rows[0];
  if (!row) return null;
  return { plan: parsePlan(row.payload), driverKey: String(row.driver_key) };
}
