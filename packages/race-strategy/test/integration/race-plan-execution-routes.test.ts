import { afterEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { client } from "@raceiq/db";
import { RacePlanSchema, type RacePlan } from "@raceiq/race-strategy-core/contracts/race-plan";
import { RaceStrategySnapshotSchema } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import {
  deleteRacePlan,
  getRaceStrategySnapshot,
  racePlanRoutes,
} from "@raceiq/race-strategy-core/server";
import { initStrategyTestAdapters } from "../support/init";

initStrategyTestAdapters();

const NOW = "2026-01-01T00:00:00.000Z";
const four = <T>(value: T) => [value, value, value, value] as [T, T, T, T];
const sessions: number[] = [];
const plans: string[] = [];

afterEach(async () => {
  for (const id of plans.splice(0)) await deleteRacePlan(id);
  for (const id of sessions.splice(0)) await deleteSession(id);
});

async function makeSession(): Promise<number> {
  const id = await insertSession("car-live", "track-live", "acc", undefined, undefined, "mine");
  sessions.push(id);
  return id;
}

function makePlan(id: string, derivedFrom: RacePlan["derivedFrom"] = null): RacePlan {
  const stint = (endLap: number) => ({
    endLap,
    startFuel: 40,
    compounds: four("Medium"),
    sourceSessionId: null,
    sourceStintId: null,
    evidence: null,
  });
  return RacePlanSchema.parse({
    id,
    name: "Live plan",
    gameId: "acc",
    carId: "car-live",
    trackId: "track-live",
    pi: null,
    totalLaps: 60,
    raceLength: { mode: "laps" },
    weather: "any",
    fuelUnit: "L",
    notes: "",
    generation: null,
    stints: [stint(20), stint(40), stint(60)],
    createdAt: NOW,
    updatedAt: NOW,
    projection: null,
    derivedFrom,
  });
}

async function insertPlan(plan: RacePlan): Promise<void> {
  plans.push(plan.id);
  await client.execute({
    sql: `INSERT INTO race_plans(id, game_id, car_id, track_id, pi, created_at, updated_at, payload, derived_from)
      VALUES(?,?,?,?,?,?,?,?,?)`,
    args: [
      plan.id,
      plan.gameId,
      plan.carId,
      plan.trackId,
      plan.pi,
      plan.createdAt,
      plan.updatedAt,
      JSON.stringify(plan),
      plan.derivedFrom ? JSON.stringify(plan.derivedFrom) : null,
    ],
  });
}

describe("M2 live execution routes", () => {
  test("E24/C21 snapshot route and shared builder return the same no-plan snapshot shape", async () => {
    const sessionId = await makeSession();
    const response = await racePlanRoutes.request(`/api/race-strategy/snapshot?sessionId=${sessionId}`, {
      headers: { "X-Game-Id": "acc" },
    });
    expect(response.status).toBe(200);
    const routeSnapshot = RaceStrategySnapshotSchema.parse(await response.json());
    const builderSnapshot = RaceStrategySnapshotSchema.parse(await getRaceStrategySnapshot(sessionId));
    expect(routeSnapshot.plan).toBeNull();
    expect(routeSnapshot.execution).toBeNull();
    expect(routeSnapshot.limits).toEqual({ minPitStops: 0, maxPitStops: null, stopsMade: 0 });
    expect(Object.keys(routeSnapshot).sort()).toEqual(Object.keys(builderSnapshot).sort());
    expect(routeSnapshot.plan).toEqual(builderSnapshot.plan);
    expect(routeSnapshot.execution).toEqual(builderSnapshot.execution);
    expect(routeSnapshot.options).toEqual(builderSnapshot.options);
    expect(routeSnapshot.limits).toEqual(builderSnapshot.limits);
    expect(routeSnapshot.pitStops).toEqual(builderSnapshot.pitStops);
    expect(routeSnapshot.pitLaneEntries).toEqual(builderSnapshot.pitLaneEntries);
  });

  test("C13 snapshot route rejects unknown session with 404 STRATEGY_NOT_FOUND", async () => {
    const response = await racePlanRoutes.request("/api/race-strategy/snapshot?sessionId=999999", {
      headers: { "X-Game-Id": "acc" },
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ code: "STRATEGY_NOT_FOUND", error: "Session not found" });
  });

  test("C15 adopt-recalculated returns 409 for stale executionRevision or planUpdatedAt", async () => {
    const sessionId = await makeSession();
    const plan = makePlan(`plan-${randomUUID()}`);
    await insertPlan(plan);
    await client.execute({
      sql: `INSERT INTO race_plan_executions(session_id, plan_id, original_plan_id, plan_updated_at, execution_revision, state, updated_at)
        VALUES(?,?,?,?,?,?,?)`,
      args: [sessionId, plan.id, plan.id, NOW, 4, "{}", NOW],
    });
    const staleRevision = await racePlanRoutes.request(`/api/race-plans/${plan.id}/adopt-recalculated`, {
      method: "POST",
      headers: { "X-Game-Id": "acc", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, executionRevision: 3, planUpdatedAt: NOW }),
    });
    expect(staleRevision.status).toBe(409);
    expect(await staleRevision.json()).toMatchObject({ code: "RACE_PLAN_EXECUTION_CONFLICT" });
    const staleTimestamp = await racePlanRoutes.request(`/api/race-plans/${plan.id}/adopt-recalculated`, {
      method: "POST",
      headers: { "X-Game-Id": "acc", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId, executionRevision: 4, planUpdatedAt: "2026-01-01T00:00:01.000Z" }),
    });
    expect(staleTimestamp.status).toBe(409);
    expect(await staleTimestamp.json()).toMatchObject({ code: "RACE_PLAN_EXECUTION_CONFLICT" });
  });

  test("C15 RacePlanSummary.derivedFrom is populated from stored replacement metadata", async () => {
    const sessionId = await makeSession();
    const original = makePlan(`plan-${randomUUID()}`);
    await insertPlan(original);
    const replacement = makePlan(`plan-${randomUUID()}`, { planId: original.id, sessionId, lap: 14, reason: "early-stop" });
    await insertPlan(replacement);
    const response = await racePlanRoutes.request("/api/race-plans/summaries", { headers: { "X-Game-Id": "acc" } });
    expect(response.status).toBe(200);
    const summaries = await response.json() as { plans: { id: string; derivedFrom?: unknown }[] };
    const found = summaries.plans.find((plan) => plan.id === replacement.id);
    expect(found?.derivedFrom).toEqual({ planId: original.id, sessionId, lap: 14, reason: "early-stop" });
    expect(summaries.plans.find((plan) => plan.id === original.id)?.derivedFrom).toBeNull();
  });

  test("plan library reads require a valid X-Game-Id header", async () => {
    for (const path of ["/api/race-plans", "/api/race-plans/summaries"]) {
      expect((await racePlanRoutes.request(`${path}?gameId=acc`)).status).toBe(400);
      expect((await racePlanRoutes.request(path, { headers: { "X-Game-Id": "nope" } })).status).toBe(400);
      expect((await racePlanRoutes.request(path, { headers: { "X-Game-Id": "acc" } })).status).toBe(200);
    }
  });
});
