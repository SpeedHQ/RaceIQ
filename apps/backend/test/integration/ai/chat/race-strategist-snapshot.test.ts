import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { client } from "@raceiq/db";
import { listEvents } from "@raceiq/event-pipeline";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { RacePlanSchema, type RacePlan } from "@raceiq/race-strategy-core/contracts/race-plan";
import { RaceStrategySnapshotSchema, toStrategyEvent, type StrategyEvent } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import {
  clearPaceEvidenceCache,
  clearSessionForecast,
  deleteRacePlan,
  getRaceStrategySnapshot,
  racePlanRoutes,
  registerRaceStrategyFeature,
} from "@raceiq/race-strategy-core/server";
import { raceStrategistTools } from "../../../../src/mastra/tools/race-strategist";

initGameAdapters();
registerRaceStrategyFeature();

const NOW = "2026-01-01T00:00:00.000Z";
const four = <T>(value: T) => [value, value, value, value] as [T, T, T, T];

interface Identity {
  sessionId: number;
  carId: string;
  trackId: string;
  pi: number;
}

const sessions: number[] = [];
const plans: string[] = [];

beforeEach(() => {
  setSystemTime(new Date(NOW));
  clearPaceEvidenceCache();
  clearSessionForecast();
});

afterEach(async () => {
  for (const id of plans.splice(0)) await deleteRacePlan(id);
  for (const id of sessions.splice(0)) await deleteSession(id);
  clearPaceEvidenceCache();
  clearSessionForecast();
  setSystemTime();
});

function metric(value: number, unit: string) {
  return { value, unit, eligibleLaps: 10, source: "history", provisional: false, unavailableReason: null };
}

const listStrategyEvents = async (sessionId: number): Promise<StrategyEvent[]> => (await listEvents({ sessionId, source: "race-strategy" })).map(toStrategyEvent);

async function seedSession(): Promise<Identity> {
  const suffix = randomUUID();
  const carId = `live-car-${suffix}`;
  const trackId = `live-track-${suffix}`;
  const sessionId = await insertSession(carId, trackId, "acc", undefined, undefined, "mine");
  sessions.push(sessionId);
  const stintId = `baseline-${sessionId}`;
  const payload = {
    id: stintId,
    sessionId,
    driverKey: "local-player",
    ordinal: 1,
    status: "completed",
    gameId: "acc",
    trackId,
    carId,
    pi: 800,
    compounds: four("Medium"),
    compatibility: {
      fuelSemanticVersion: "fuel-v1",
      tireSemanticVersions: four("tire-v1"),
      setupKey: "setup-1",
      conditions: { weather: "dry", airTemperatureC: 25, trackTemperatureC: 30 },
    },
    startedAt: "2025-12-31T23:45:00.000Z",
    endedAt: NOW,
    firstLapNumber: 1,
    lastLapNumber: 10,
    boundary: { reason: "pit-visit", confidence: "observed" },
    completedLaps: 10,
    fuel: metric(1, "L/lap"),
    tires: [0, 1, 2, 3].map(() => metric(0.01, "wearFraction/lap")),
    measuredFuelUsed: 10,
    fuelUnit: "L",
    fuelCoverage: "complete",
    averageLapSeconds: 90,
    paceLaps: 10,
    exclusions: [],
    algorithmVersion: "race-plan-test",
    revision: 1,
  };
  await client.execute({
    sql: "INSERT INTO strategy_stints(id, session_id, driver_key, ordinal, status, payload) VALUES(?,?,?,?,?,?)",
    args: [stintId, sessionId, "local-player", 1, "completed", JSON.stringify(payload)],
  });
  return { sessionId, carId, trackId, pi: 800 };
}

function makePlan(identity: Identity): RacePlan {
  const stint = (endLap: number, startFuel: number) => ({
    endLap,
    startFuel,
    compounds: four("Medium"),
    sourceSessionId: null,
    sourceStintId: null,
    evidence: null,
  });
  return RacePlanSchema.parse({
    id: `live-plan-${randomUUID()}`,
    name: "Live S1",
    gameId: "acc",
    carId: identity.carId,
    trackId: identity.trackId,
    pi: identity.pi,
    totalLaps: 60,
    raceLength: { mode: "laps" },
    weather: "dry",
    fuelUnit: "L",
    notes: "",
    generation: { fuelCapacity: 32, fuelReserve: 0, energyReserveFraction: 0 },
    stints: [stint(20, 32), stint(40, 12), stint(60, 12)],
    createdAt: NOW,
    updatedAt: NOW,
    projection: null,
    derivedFrom: null,
  });
}

async function insertSessionPlan(identity: Identity, plan: RacePlan): Promise<void> {
  plans.push(plan.id);
  await client.execute({
    sql: `INSERT INTO race_plans(id, game_id, car_id, track_id, pi, created_at, updated_at, payload, derived_from)
      VALUES(?,?,?,?,?,?,?,?,?)`,
    args: [
      plan.id, plan.gameId, plan.carId, plan.trackId, plan.pi, plan.createdAt, plan.updatedAt,
      JSON.stringify(plan), plan.derivedFrom ? JSON.stringify(plan.derivedFrom) : null,
    ],
  });
  await client.execute({
    sql: "INSERT INTO session_race_plans(session_id, plan_id, driver_key, captured_at, payload) VALUES(?,?,?,?,?)",
    args: [identity.sessionId, plan.id, "local-player", NOW, JSON.stringify(plan)],
  });
  await client.execute({
    sql: `INSERT INTO active_race_plans(game_id, car_id, track_id, plan_id) VALUES(?,?,?,?)
      ON CONFLICT(game_id, car_id, track_id) DO UPDATE SET plan_id=excluded.plan_id`,
    args: [plan.gameId, plan.carId, plan.trackId, plan.id],
  });
}

test("E24 snapshot route deep-equals get_race_strategy_snapshot tool for plan and no-plan sessions", async () => {
  const tool = raceStrategistTools.get_race_strategy_snapshot as unknown as {
    execute: (input: { sessionId: number }) => Promise<unknown>;
  };
  const sessionsToCheck: number[] = [];

  const noPlanIdentity = await seedSession();
  sessionsToCheck.push(noPlanIdentity.sessionId);

  const withPlanIdentity = await seedSession();
  const plan = makePlan(withPlanIdentity);
  await insertSessionPlan(withPlanIdentity, plan);
  sessionsToCheck.push(withPlanIdentity.sessionId);

  for (const sessionId of sessionsToCheck) {
    const response = await racePlanRoutes.request(`/api/race-strategy/snapshot?sessionId=${sessionId}`, {
      headers: { "X-Game-Id": "acc" },
    });
    expect(response.status).toBe(200);
    const routeSnapshot = RaceStrategySnapshotSchema.parse(await response.json());
    const { events, ...toolResult } = await tool.execute({ sessionId }) as { events: StrategyEvent[] };
    expect(events).toEqual(await listStrategyEvents(sessionId));
    expect(RaceStrategySnapshotSchema.parse(toolResult)).toEqual(routeSnapshot);
    expect(routeSnapshot).toEqual(RaceStrategySnapshotSchema.parse(await getRaceStrategySnapshot(sessionId)));
  }
});
