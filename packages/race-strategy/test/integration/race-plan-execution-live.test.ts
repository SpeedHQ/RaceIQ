import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { saveLapConditions, LAP_CONDITIONS_DERIVATION_VERSION } from "@raceiq/race-strategy-core/server";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { client } from "@raceiq/db";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import { listEvents, subscribe, type PipelineEvent } from "@raceiq/event-pipeline";
import { RacePlanSchema, type RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import { RaceStrategySnapshotSchema, toStrategyEvent, upcomingStopLaps, type StrategyEvent } from "@raceiq/shared/racing/strategy/race-time-strategy";
import {
  clearPaceEvidenceCache,
  clearSessionForecast,
  deleteRacePlan,
  flushLiveStrategyQueue,
  getRacePlan,
  getRacePlanExecution,
  getRaceStrategySnapshot,
  adoptRecalculatedPlan,
  processLiveLap,
  racePlanRoutes,
  setActiveStrategySession,
  type LiveLapInput,
} from "@raceiq/race-strategy-core/server";
import type { PitServiceEvidence } from "@raceiq/race-strategy-core/server/strategy-context";
import { initStrategyTestAdapters } from "../support/init";

initStrategyTestAdapters();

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

function makePlan(identity: Identity, options: { maxPitStops?: number; fuelCapacity?: number | null } = {}): RacePlan {
  const id = `live-plan-${randomUUID()}`;
  const stint = (endLap: number, startFuel: number) => ({
    endLap,
    startFuel,
    compounds: four("Medium"),
    sourceSessionId: null,
    sourceStintId: null,
    evidence: null,
  });
  return RacePlanSchema.parse({
    id,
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
    generation: options.fuelCapacity === null ? null : { fuelCapacity: options.fuelCapacity ?? 32, fuelReserve: 0, energyReserveFraction: 0 },
    ...(options.maxPitStops === undefined ? {} : { maxPitStops: options.maxPitStops }),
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

function makeLap(identity: Identity, lapNumber: number, overrides: Partial<LiveLapInput> = {}): LiveLapInput {
  return {
    sessionId: identity.sessionId,
    lapId: lapNumber,
    lapNumber,
    lapTime: 90,
    valid: true,
    classification: "pace" as never,
    gameId: "acc",
    carId: identity.carId,
    trackId: identity.trackId,
    pi: identity.pi,
    packets: [],
    fuelStart: Math.max(0, 32 - lapNumber + 1),
    fuelEnd: Math.max(0, 32 - lapNumber),
    compounds: four("Medium"),
    wetness: "dry",
    wearEnd: four(Math.min(0.9, lapNumber * 0.01)),
    visits: [],
    recordedAt: NOW,
    ...overrides,
  };
}

function pitVisit(entryLap: number, overrides: Partial<PitServiceEvidence> = {}): PitServiceEvidence {
  return {
    entryLap,
    fuelAdded: 30,
    tyresChanged: four(true),
    compounds: four("Medium"),
    energyAdded: null,
    stationarySeconds: 5,
    penaltySeconds: null,
    pitSignal: true,
    ...overrides,
  };
}

async function planRowsForCar(identity: Identity): Promise<{ id: string; payload: string; updated_at: string }[]> {
  const result = await client.execute({
    sql: "SELECT id, payload, updated_at FROM race_plans WHERE car_id = ? ORDER BY created_at ASC, id ASC",
    args: [identity.carId],
  });
  return result.rows.map((row) => ({ id: String(row.id), payload: String(row.payload), updated_at: String(row.updated_at) }));
}

async function boundPlanId(identity: Identity): Promise<{ sessionPlanId: string; activePlanId: string }> {
  const sessionRow = await client.execute({ sql: "SELECT plan_id FROM session_race_plans WHERE session_id = ?", args: [identity.sessionId] });
  const activeRow = await client.execute({
    sql: "SELECT plan_id FROM active_race_plans WHERE game_id = ? AND car_id = ? AND track_id = ?",
    args: ["acc", identity.carId, identity.trackId],
  });
  return {
    sessionPlanId: String(sessionRow.rows[0]?.plan_id ?? ""),
    activePlanId: String(activeRow.rows[0]?.plan_id ?? ""),
  };
}

describe("M2 live execution integration", () => {
  test("C8/C15 skipped stop creates replacement and second off-plan rewrites it without touching original", async () => {
    const identity = await seedSession();
    const original = makePlan(identity);
    await insertSessionPlan(identity, original);
    const before = await planRowsForCar(identity);
    expect(before).toHaveLength(1);

    processLiveLap(makeLap(identity, 21, { fuelEnd: 11, wearEnd: four(0.21) }));
    await flushLiveStrategyQueue(identity.sessionId);
    const firstExecution = await getRacePlanExecution(identity.sessionId);
    expect(firstExecution).not.toBeNull();
    expect(firstExecution!.planId).not.toBe(original.id);
    expect(firstExecution!.originalPlanId).toBe(original.id);
    expect(firstExecution!.replacement).not.toBeNull();
    const replacementId = firstExecution!.planId;
    plans.push(replacementId);
    const replacement = await getRacePlan(replacementId);
    expect(replacement.derivedFrom).toEqual({ planId: original.id, sessionId: identity.sessionId, lap: 21, reason: "skipped-stop" });
    const afterFirst = await planRowsForCar(identity);
    expect(afterFirst.map((row) => row.id).sort()).toEqual([original.id, replacementId].sort());
    expect(afterFirst.find((row) => row.id === original.id)).toEqual(before[0]);
    expect(await boundPlanId(identity)).toEqual({ sessionPlanId: replacementId, activePlanId: replacementId });

    processLiveLap(makeLap(identity, 22, { fuelEnd: 10, wearEnd: four(0.22), visits: [pitVisit(22, { fuelAdded: 20, tyresChanged: four(false) })] }));
    await flushLiveStrategyQueue(identity.sessionId);
    const secondExecution = await getRacePlanExecution(identity.sessionId);
    expect(secondExecution?.planId).toBe(replacementId);
    expect(secondExecution?.stops.map((stop) => stop.lap)).toEqual([22]);
    expect(secondExecution?.replacement?.planId).toBe(replacementId);
    expect(secondExecution?.replacement?.lap).toBe(22);
    const rewritten = await getRacePlan(replacementId);
    expect(rewritten.derivedFrom).toEqual({ planId: original.id, sessionId: identity.sessionId, lap: 22, reason: expect.any(String) });
    const afterSecond = await planRowsForCar(identity);
    expect(afterSecond).toHaveLength(2);
    expect(afterSecond.filter((row) => row.id === original.id)).toEqual(before);
    expect(await boundPlanId(identity)).toEqual({ sessionPlanId: replacementId, activePlanId: replacementId });
  });

  test("a failure after the state row save rolls the whole lap back", async () => {
    const identity = await seedSession();
    const original = makePlan(identity);
    await insertSessionPlan(identity, original);
    const stateRevision = async () => Number((await client.execute({ sql: "SELECT revision FROM race_strategy_states WHERE session_id = ?", args: [identity.sessionId] })).rows[0]?.revision ?? 0);
    const eventCount = async () => (await listStrategyEvents(identity.sessionId)).length;
    const revisionBefore = await stateRevision();
    const plansBefore = await planRowsForCar(identity);

    await client.execute("CREATE TRIGGER fail_strategy_event_insert BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'forced failure'); END");
    try {
      await processLiveLap(makeLap(identity, 21, { fuelEnd: 11, wearEnd: four(0.21) })).catch(() => undefined);
      await flushLiveStrategyQueue(identity.sessionId).catch(() => undefined);
    } finally {
      await client.execute("DROP TRIGGER fail_strategy_event_insert");
    }

    expect(await stateRevision()).toBe(revisionBefore);
    expect(await eventCount()).toBe(0);
    expect(await planRowsForCar(identity)).toEqual(plansBefore);
    expect(await boundPlanId(identity)).toEqual({ sessionPlanId: original.id, activePlanId: original.id });
  });

  test("C9/C10 no feasible replacement saves no plan and marks execution activeFeasible false, retrying next lap", async () => {
    const identity = await seedSession();
    const original = makePlan(identity, { fuelCapacity: null });
    await insertSessionPlan(identity, original);

    processLiveLap(makeLap(identity, 1, {
      fuelStart: 10,
      fuelEnd: 9,
      wearEnd: four(0.01),
      visits: [pitVisit(1, { fuelAdded: 9, tyresChanged: four(true) })],
    }));
    await flushLiveStrategyQueue(identity.sessionId);
    const firstExecution = await getRacePlanExecution(identity.sessionId);
    expect(firstExecution?.planId).toBe(original.id);
    expect(firstExecution?.replacement).toBeNull();
    expect(firstExecution?.activeFeasible).toBe(false);
    expect(firstExecution?.stops).toHaveLength(1);
    expect(await planRowsForCar(identity)).toHaveLength(1);
    expect(await boundPlanId(identity)).toEqual({ sessionPlanId: original.id, activePlanId: original.id });

    processLiveLap(makeLap(identity, 2, {
      fuelStart: 9,
      fuelEnd: 8,
      wearEnd: four(0.02),
      visits: [pitVisit(2, { fuelAdded: 8, tyresChanged: four(true) })],
    }));
    await flushLiveStrategyQueue(identity.sessionId);
    const secondExecution = await getRacePlanExecution(identity.sessionId);
    expect(secondExecution?.planId).toBe(original.id);
    expect(secondExecution?.activeFeasible).toBe(false);
    expect(secondExecution?.stops).toHaveLength(2);
    expect(await planRowsForCar(identity)).toHaveLength(1);
    expect(await boundPlanId(identity)).toEqual({ sessionPlanId: original.id, activePlanId: original.id });
  });

  test("a burst of laps broadcasts one snapshot, for the newest lap, even when that lap fails to save", async () => {
    const identity = await seedSession();
    await insertSessionPlan(identity, makePlan(identity));
    const laps: number[] = [];
    const options: unknown[] = [];
    const socket = {
      data: {},
      send: (message: string) => {
        const parsed = JSON.parse(message);
        if (parsed.type !== "race-strategy-snapshot" || parsed.snapshot.sessionId !== identity.sessionId) return;
        laps.push(parsed.snapshot.lap);
        options.push(parsed.snapshot.options);
      },
    } as unknown as Parameters<typeof wsManager.addClient>[0];
    wsManager.addClient(socket);
    setActiveStrategySession(identity.sessionId);
    try {
      await Promise.all([1, 2, 3].map((lap) => processLiveLap(makeLap(identity, lap))));
      expect(laps).toEqual([3]);
      const snapshot = await getRaceStrategySnapshot(identity.sessionId);
      expect(options[0]).toEqual(JSON.parse(JSON.stringify(snapshot.options)));

      laps.length = 0;
      await client.execute("CREATE TRIGGER fail_lap_five BEFORE UPDATE ON race_strategy_states WHEN NEW.lap = 5 BEGIN SELECT RAISE(ABORT, 'forced failure'); END");
      try {
        await Promise.all([4, 5].map((lap) => processLiveLap(makeLap(identity, lap))));
      } finally {
        await client.execute("DROP TRIGGER fail_lap_five");
      }
      expect(laps).toEqual([4]);
    } finally {
      setActiveStrategySession(null);
      wsManager.removeClient(socket);
    }
  });

  test("P3 burst processes every lap in order and records the middle lap pit stop", async () => {
    const identity = await seedSession();
    const original = makePlan(identity);
    await insertSessionPlan(identity, original);

    const first = processLiveLap(makeLap(identity, 19, { fuelEnd: 13, wearEnd: four(0.19) }));
    const second = processLiveLap(makeLap(identity, 20, { fuelEnd: 12, wearEnd: four(0.20), visits: [pitVisit(20)] }));
    const third = processLiveLap(makeLap(identity, 21, { fuelEnd: 11, wearEnd: four(0.01) }));
    await flushLiveStrategyQueue(identity.sessionId);
    await Promise.all([first, second, third]);

    const execution = await getRacePlanExecution(identity.sessionId);
    expect(execution).not.toBeNull();
    expect(execution!.planId).toBe(original.id);
    expect(execution!.stops.map((stop) => stop.lap)).toEqual([20]);
    expect(execution!.pitLaneEntries.map((entry) => ({ lap: entry.lap, kind: entry.kind }))).toEqual([{ lap: 20, kind: "pit-stop" }]);
    expect(execution!.currentPlanStintIndex).toBe(1);
    expect(execution!.remainingStopLaps).toEqual([40]);
    expect(await planRowsForCar(identity)).toHaveLength(1);
  });
});

describe("live stops and plans that change mid-session", () => {
  test("a stop made without a plan is kept unchecked and carried into the plan chosen later", async () => {
    const identity = await seedSession();
    await processLiveLap(makeLap(identity, 5, { visits: [pitVisit(5)] }));
    await flushLiveStrategyQueue(identity.sessionId);
    expect(await getRacePlanExecution(identity.sessionId)).toBeNull();
    const { pitStops } = await getRaceStrategySnapshot(identity.sessionId);
    expect(pitStops).toHaveLength(1);
    expect(pitStops[0]).toMatchObject({ ordinal: 1, lap: 5, plannedLap: null, tyreVerdict: four({ change: "not-checked", compound: "not-checked" }) });

    const plan = makePlan(identity);
    await insertSessionPlan(identity, plan);
    await processLiveLap(makeLap(identity, 6));
    await flushLiveStrategyQueue(identity.sessionId);
    const execution = await getRacePlanExecution(identity.sessionId);
    expect(execution?.planId).toBe(plan.id);
    expect(execution?.stops.map((stop) => stop.lap)).toEqual([5]);
    expect(execution?.remainingStopLaps).toEqual([20, 40]);
  });

  test("choosing another plan moves the execution to it and stores one plan-switched event", async () => {
    const identity = await seedSession();
    await insertSessionPlan(identity, makePlan(identity));
    await processLiveLap(makeLap(identity, 1));
    await flushLiveStrategyQueue(identity.sessionId);

    const chosen = makePlan(identity);
    await client.execute({ sql: "DELETE FROM session_race_plans WHERE session_id = ?", args: [identity.sessionId] });
    await insertSessionPlan(identity, chosen);
    for (const lapNumber of [2, 3]) await processLiveLap(makeLap(identity, lapNumber));
    await flushLiveStrategyQueue(identity.sessionId);

    expect((await getRacePlanExecution(identity.sessionId))?.planId).toBe(chosen.id);
    const switched = (await listStrategyEvents(identity.sessionId)).filter((event) => event.eventKey === "plan-switched");
    expect(switched).toHaveLength(1);
    expect(switched[0]).toMatchObject({ lap: 2, payload: { planId: chosen.id, nextStopLap: 20, remainingStops: 2 } });
  });
});

describe("F1 pit window drives default minimum pit stops", () => {
  async function seedF1(window: number | null, plan: boolean): Promise<number> {
    const suffix = randomUUID();
    const identity: Identity = {
      sessionId: await insertSession(`f1-car-${suffix}`, `f1-track-${suffix}`, "f1-2025", undefined, undefined, "mine"),
      carId: `f1-car-${suffix}`,
      trackId: `f1-track-${suffix}`,
      pi: 800,
    };
    sessions.push(identity.sessionId);
    if (plan) {
      const base = makePlan(identity);
      await insertSessionPlan(identity, RacePlanSchema.parse({ ...base, gameId: "f1-2025", totalLaps: 20, stints: [{ ...base.stints[0]!, endLap: 20 }] }));
    }
    const packets = (value: number | undefined) => [{ gameId: "f1-2025", f1: value === undefined ? {} : { pitStopWindowIdealLap: value } }] as unknown as LiveLapInput["packets"];
    const lap = (n: number, value: number | undefined) => processLiveLap(makeLap(identity, n, { gameId: "f1-2025", packets: packets(value), fuelEnd: 50 - n, wearEnd: four(n * 0.01) }));
    await lap(1, window ?? undefined);
    await flushLiveStrategyQueue(identity.sessionId);
    return identity.sessionId;
  }

  test("reported window gives one minimum stop with no plan", async () => {
    const sessionId = await seedF1(22, false);
    expect((await getRaceStrategySnapshot(sessionId)).limits.minPitStops).toBe(1);
  });

  test("window 0 gives no minimum stop even in a 20-lap race", async () => {
    const sessionId = await seedF1(0, true);
    expect((await getRaceStrategySnapshot(sessionId)).limits.minPitStops).toBe(0);
  });

  test("ACC keeps no minimum stop and ignores any window", async () => {
    const identity = await seedSession();
    processLiveLap(makeLap(identity, 1, { packets: [{ gameId: "acc", f1: { pitStopWindowIdealLap: 22 } }] as unknown as LiveLapInput["packets"] }));
    await flushLiveStrategyQueue(identity.sessionId);
    expect((await getRaceStrategySnapshot(identity.sessionId)).limits.minPitStops).toBe(0);
  });

  test("no reported window falls back to race length", async () => {
    const sessionId = await seedF1(null, true);
    expect((await getRaceStrategySnapshot(sessionId)).limits.minPitStops).toBe(1);
  });
});

describe("M3 strategy events and damage", () => {
  test("C23/C25 skipped stop stores one replacement-plan-created event, lists it from the pipeline and delivers it once to subscribers", async () => {
    const identity = await seedSession();
    const original = makePlan(identity);
    await insertSessionPlan(identity, original);
    const delivered: PipelineEvent[] = [];
    const unsubscribe = subscribe({ source: "race-strategy", durable: true }, (event) => { if (event.sessionId === identity.sessionId) delivered.push(event); });
    try {
      processLiveLap(makeLap(identity, 21, { fuelEnd: 11, wearEnd: four(0.21) }));
      await flushLiveStrategyQueue(identity.sessionId);
      const execution = await getRacePlanExecution(identity.sessionId);
      plans.push(execution!.planId);
      processLiveLap(makeLap(identity, 22, { fuelEnd: 10, wearEnd: four(0.22) }));
      await flushLiveStrategyQueue(identity.sessionId);

      const stored = await listStrategyEvents(identity.sessionId);
      const created = stored.filter((event) => event.eventKey === "replacement-plan-created");
      expect(created).toHaveLength(1);
      expect(created[0]!.payload).toMatchObject({ planId: execution!.planId, reason: "skipped-stop" });
      expect(stored.filter((event) => event.eventKey === "off-plan")).toHaveLength(1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(delivered.map((event) => Number(event.id))).toEqual(stored.map((event) => event.id));
      expect(RaceStrategySnapshotSchema.parse(await getRaceStrategySnapshot(identity.sessionId))).not.toHaveProperty("events");
    } finally {
      unsubscribe();
    }
  });

  test("C20/C23 ACC damage on a lap gives damage status measuring with no cost and one damage-detected event; a repair clears it", async () => {
    const identity = await seedSession();
    await insertSessionPlan(identity, makePlan(identity));
    const damaged = (front: number) => [{ gameId: "acc", acc: { carDamage: { front, rear: 0, left: 0, right: 0, centre: 0 } } }] as unknown as LiveLapInput["packets"];
    for (const lap of [1, 2]) {
      processLiveLap(makeLap(identity, lap, { packets: damaged(0) }));
      await flushLiveStrategyQueue(identity.sessionId);
    }
    let snapshot = RaceStrategySnapshotSchema.parse(await getRaceStrategySnapshot(identity.sessionId));
    expect(snapshot.damage).toMatchObject({ damaged: false, status: "none" });

    for (const lap of [3, 4]) {
      processLiveLap(makeLap(identity, lap, { packets: damaged(6) }));
      await flushLiveStrategyQueue(identity.sessionId);
    }
    snapshot = RaceStrategySnapshotSchema.parse(await getRaceStrategySnapshot(identity.sessionId));
    expect(snapshot.damage).toMatchObject({ damaged: true, status: "measuring", sinceLap: 3, costSecondsPerLap: null });
    expect((await listStrategyEvents(identity.sessionId)).filter((event) => event.eventKey === "damage-detected")).toHaveLength(1);

    processLiveLap(makeLap(identity, 5, { packets: damaged(0) }));
    await flushLiveStrategyQueue(identity.sessionId);
    snapshot = RaceStrategySnapshotSchema.parse(await getRaceStrategySnapshot(identity.sessionId));
    expect(snapshot.damage).toMatchObject({ damaged: false, status: "none" });
    expect((await listStrategyEvents(identity.sessionId)).filter((event) => event.eventKey === "damage-repaired")).toHaveLength(1);
  });
});

async function seedLapConditions(identity: Identity, sessionId: number, compound: string, wetness: string, lapSeconds: number, count: number): Promise<void> {
  for (let index = 1; index <= count; index++) {
    const inserted = await client.execute({
      sql: "INSERT INTO laps(session_id,lap_number,lap_time,is_valid) VALUES(?,?,?,1)",
      args: [sessionId, index, lapSeconds],
    });
    await saveLapConditions({
      lapId: Number(inserted.lastInsertRowid),
      sessionId,
      gameId: "acc",
      carId: identity.carId,
      trackId: identity.trackId,
      pi: identity.pi,
      lapSeconds,
      valid: true,
      classification: "pace",
      compounds: four(compound),
      wetness: wetness as never,
      fuelStart: null,
      fuelEnd: null,
      fuelUnit: null,
      wearStart: null,
      wearEnd: null,
      recordedAt: NOW,
      status: "ok",
      derivationVersion: LAP_CONDITIONS_DERIVATION_VERSION,
      damaged: false,
    });
  }
}

async function seedHistorySession(identity: Identity): Promise<number> {
  const id = await insertSession(identity.carId, identity.trackId, "acc", undefined, undefined, "mine");
  sessions.push(id);
  return id;
}

async function skippedStopRaceSeconds(compound: string, wetness: string, history: { compound: string; wetness: string }, liveLaps: number): Promise<{ feasible: boolean | undefined; seconds: number | null | undefined; confidence: string | undefined }> {
  const identity = await seedSession();
  const original = makePlan(identity);
  await insertSessionPlan(identity, original);
  await seedLapConditions(identity, await seedHistorySession(identity), history.compound, history.wetness, 80, 6);
  if (liveLaps > 0) await seedLapConditions(identity, identity.sessionId, compound, wetness, 70, liveLaps);
  processLiveLap(makeLap(identity, 21, { fuelEnd: 11, wearEnd: four(0.21), compounds: four(compound), wetness: wetness as never }));
  await flushLiveStrategyQueue(identity.sessionId);
  const execution = await getRacePlanExecution(identity.sessionId);
  if (execution && execution.planId !== original.id) {
    plans.push(execution.planId);
    const replacement = await getRacePlan(execution.planId);
    return { feasible: execution.activeFeasible, seconds: replacement.projection?.raceSeconds, confidence: replacement.projection?.confidence };
  }
  return { feasible: execution?.activeFeasible, seconds: undefined, confidence: undefined };
}

describe("fitted compound without a pace cell", () => {
  test("replacement is created from the same-weather cell at low confidence", async () => {
    const result = await skippedStopRaceSeconds("dry_compound", "dry", { compound: "Dry", wetness: "dry" }, 0);
    expect(result.feasible).toBe(true);
    expect(result.confidence).toBe("low");
    expect(result.seconds).toBeGreaterThan(0);
  });

  test("two clean live laps on the fitted compound drive the pace", async () => {
    const borrowed = await skippedStopRaceSeconds("dry_compound", "dry", { compound: "Dry", wetness: "dry" }, 0);
    const measured = await skippedStopRaceSeconds("dry_compound", "dry", { compound: "Dry", wetness: "dry" }, 2);
    expect(measured.feasible).toBe(true);
    expect(measured.seconds!).toBeLessThan(borrowed.seconds!);
  });
});

describe("timed plan follows the live session clock", () => {
  const clockPacket = (timeLeftSeconds: number | null) => [{
    gameId: "acc",
    CurrentRaceTime: 900,
    CurrentLap: 1,
    LapNumber: 11,
    ...(timeLeftSeconds == null ? {} : { acc: { sessionTimeLeftMs: timeLeftSeconds * 1000 } }),
  }] as unknown as LiveLapInput["packets"];

  async function timedExecution(options: { timeLeftSeconds: number | null; cleanLaps?: number; lapBased?: boolean }) {
    const identity = await seedSession();
    const saved = options.lapBased
      ? makePlan(identity)
      : RacePlanSchema.parse({ ...makePlan(identity), raceLength: { mode: "time", durationSeconds: 5400, averageLapSeconds: 90 } });
    await insertSessionPlan(identity, saved);
    await seedLapConditions(identity, identity.sessionId, "Medium", "dry", 90, options.cleanLaps ?? 4);
    const rowsBefore = await planRowsForCar(identity);
    processLiveLap(makeLap(identity, 10, { packets: clockPacket(options.timeLeftSeconds) }));
    await flushLiveStrategyQueue(identity.sessionId);
    const execution = await getRacePlanExecution(identity.sessionId);
    expect(execution).not.toBeNull();
    expect(execution!.planId).toBe(saved.id);
    expect(await planRowsForCar(identity)).toEqual(rowsBefore);
    return { execution: execution!, saved, snapshot: RaceStrategySnapshotSchema.parse(await getRaceStrategySnapshot(identity.sessionId)) };
  }

  test("a shorter live clock moves the finish lap earlier and skips stops beyond it", async () => {
    const { execution, saved, snapshot } = await timedExecution({ timeLeftSeconds: 2700 });
    expect(execution.liveFinishLap).toBe(40);
    expect(execution.remainingStopLaps).toEqual([20, 40]);
    expect(upcomingStopLaps(execution)).toEqual([20]);
    expect(snapshot.execution?.liveFinishLap).toBe(40);
    expect(snapshot.plan?.totalLaps).toBe(saved.totalLaps);
    expect(snapshot.plan?.stints.map((stint) => stint.endLap)).toEqual([20, 40, 60]);
  });

  test("a longer live clock moves the finish lap later and keeps every planned stop", async () => {
    const { execution, snapshot } = await timedExecution({ timeLeftSeconds: 5400 });
    expect(execution.liveFinishLap).toBe(70);
    expect(execution.remainingStopLaps).toEqual([20, 40]);
    expect(snapshot.plan?.totalLaps).toBe(60);
  });

  test("stops beyond the live finish lap stay in the persisted execution", async () => {
    const { execution } = await timedExecution({ timeLeftSeconds: 2700 });
    expect(execution.liveFinishLap).toBe(40);
    expect(execution.remainingStopLaps).toEqual([20, 40]);
  });

  test("a replacement created after a skipped stop carries the live finish lap", async () => {
    const identity = await seedSession();
    const saved = RacePlanSchema.parse({ ...makePlan(identity), raceLength: { mode: "time", durationSeconds: 5400, averageLapSeconds: 90 } });
    await insertSessionPlan(identity, saved);
    await seedLapConditions(identity, identity.sessionId, "Medium", "dry", 90, 4);
    processLiveLap(makeLap(identity, 21, { fuelEnd: 11, wearEnd: four(0.21), packets: clockPacket(2700) }));
    await flushLiveStrategyQueue(identity.sessionId);
    const execution = await getRacePlanExecution(identity.sessionId);
    expect(execution?.replacement).not.toBeNull();
    expect(execution!.liveFinishLap).toBe(51);
    plans.push(execution!.planId);
    const replacement = await getRacePlan(execution!.planId);
    expect(replacement.totalLaps).toBe(51);
    expect(replacement.stints.at(-1)!.endLap).toBe(51);
    expect(replacement.raceLength).toMatchObject({ mode: "time", averageLapSeconds: 90 });
    expect((await getRacePlan(saved.id)).totalLaps).toBe(60);
  });

  test("adopting a recommendation computed on the live plan saves the live finish", async () => {
    const identity = await seedSession();
    const saved = RacePlanSchema.parse({ ...makePlan(identity), raceLength: { mode: "time", durationSeconds: 5400, averageLapSeconds: 90 } });
    await insertSessionPlan(identity, saved);
    await seedLapConditions(identity, identity.sessionId, "Medium", "dry", 90, 4);
    processLiveLap(makeLap(identity, 10, { packets: clockPacket(2700) }));
    await flushLiveStrategyQueue(identity.sessionId);
    const execution = (await getRacePlanExecution(identity.sessionId))!;
    expect(execution.liveFinishLap).toBe(40);
    const recommended = {
      stints: saved.stints.slice(0, 2).map((stint) => ({ endLap: stint.endLap, startFuel: stint.startFuel, compounds: stint.compounds, sourceSessionId: null, sourceStintId: null, evidence: null })),
      conditionsSource: [],
      projection: { raceSeconds: 3600, laps: 40, stops: 1, pitSeconds: 30, marginSeconds: 0, confidence: "measured", basis: "race-time" },
      deltaSeconds: 0,
      label: "live",
      tags: ["recommended"],
      stopWindows: [],
      repairAtStop: [],
    };
    await client.execute({
      sql: "UPDATE race_plan_executions SET state = ? WHERE session_id = ?",
      args: [JSON.stringify({ ...execution, active: "recalculated", recalculated: recommended }), identity.sessionId],
    });
    const adopted = await adoptRecalculatedPlan(saved.id, { sessionId: identity.sessionId, executionRevision: execution.executionRevision, planUpdatedAt: execution.planUpdatedAt });
    expect(adopted.totalLaps).toBe(40);
    expect(adopted.stints.at(-1)!.endLap).toBe(40);
    expect((await getRacePlanExecution(identity.sessionId))!.remainingStopLaps).toEqual([20]);
  });

  test("no live finish lap without a usable clock, without two clean laps, or on a lap-based plan", async () => {
    expect((await timedExecution({ timeLeftSeconds: null })).execution.liveFinishLap).toBeNull();
    expect((await timedExecution({ timeLeftSeconds: 0 })).execution.liveFinishLap).toBeNull();
    expect((await timedExecution({ timeLeftSeconds: 2700, cleanLaps: 1 })).execution.liveFinishLap).toBeNull();
    const lapBased = await timedExecution({ timeLeftSeconds: 2700, lapBased: true });
    expect(lapBased.execution.liveFinishLap).toBeNull();
    expect(lapBased.execution.remainingStopLaps).toEqual([20, 40]);
  });
});
