import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { client } from "@raceiq/db";
import { listEvents } from "@raceiq/event-pipeline";
import { loadSettings, saveSettings } from "@raceiq/runtime-config/settings";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { RacePlanSchema, type RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import { AUTO_PLAN_LOCK_LAPS, AutoRacePlanStatusSchema } from "@raceiq/shared/racing/strategy/auto-race-plan";
import { RaceStrategySnapshotSchema, toStrategyEvent } from "@raceiq/shared/racing/strategy/race-time-strategy";
import {
  clearPaceEvidenceCache,
  clearSessionForecast,
  flushLiveStrategyQueue,
  adoptRecalculatedPlan,
  getRacePlanExecution,
  getRaceStrategySnapshot,
  listRacePlans,
  processLiveLap,
  racePlanRoutes,
  setActiveStrategySession,
  type LiveLapInput,
} from "@raceiq/race-strategy-core/server";
import type { PitServiceEvidence } from "@raceiq/race-strategy-core/server/strategy-context";
import { saveAutoPlanInTransaction } from "@raceiq/race-strategy-core/server/auto-race-plan";
import { captureSessionRacePlan, getRacePlanGenerationReport } from "@raceiq/race-strategy-core/server";
import { initStrategyTestAdapters } from "../support/init";

initStrategyTestAdapters();

const NOW = "2026-01-01T00:00:00.000Z";
const four = <T>(value: T) => [value, value, value, value] as [T, T, T, T];
const originalSettings = loadSettings();

interface Identity { sessionId: number; carId: string; trackId: string; pi: number }

const sessions: number[] = [];
const planIds = new Set<string>();

beforeEach(() => {
  setSystemTime(new Date(NOW));
  clearPaceEvidenceCache();
  clearSessionForecast();
  saveSettings({ ...loadSettings(), autoRacePlanEnabled: true });
});

afterEach(async () => {
  setActiveStrategySession(null);
  saveSettings(originalSettings);
  for (const id of sessions.splice(0)) await deleteSession(id);
  for (const id of planIds) await client.execute({ sql: "DELETE FROM race_plans WHERE id = ?", args: [id] });
  planIds.clear();
  // Keeping an automatic plan makes it manual and active, so clean up by this file's cars.
  await client.execute("DELETE FROM active_race_plans WHERE car_id LIKE 'auto-car-%'");
  await client.execute("DELETE FROM race_plans WHERE car_id LIKE 'auto-car-%' OR json_extract(payload, '$.origin') = 'auto'");
  clearPaceEvidenceCache();
  clearSessionForecast();
  setSystemTime();
});

function metric(value: number, unit: string, eligibleLaps: number) {
  return { value, unit, eligibleLaps, source: "history", provisional: false, unavailableReason: null };
}

async function seedSession(historyLaps = 2, wearRate: number | null = 0.005, averageLapSeconds: number | null = 90): Promise<Identity> {
  const suffix = randomUUID();
  const carId = `auto-car-${suffix}`;
  const trackId = `auto-track-${suffix}`;
  const historyId = await insertSession(carId, trackId, "ac-evo", undefined, undefined, "mine");
  sessions.push(historyId);
  if (historyLaps === 0) {
    const live = await insertSession(carId, trackId, "ac-evo", undefined, undefined, "mine");
    sessions.push(live);
    return { sessionId: live, carId, trackId, pi: 0 };
  }
  const stintId = `auto-baseline-${historyId}`;
  const payload = {
    id: stintId, sessionId: historyId, driverKey: "local-player", ordinal: 1, status: "completed", gameId: "ac-evo", trackId, carId, pi: null,
    compounds: four("Medium"),
    compatibility: { fuelSemanticVersion: "fuel-v1", tireSemanticVersions: four("tire-v1"), setupKey: "setup-1", conditions: { weather: "dry", airTemperatureC: 25, trackTemperatureC: 30 } },
    startedAt: "2025-12-31T23:45:00.000Z", endedAt: NOW, firstLapNumber: 1, lastLapNumber: historyLaps,
    boundary: { reason: "pit-visit", confidence: "observed" }, completedLaps: historyLaps,
    fuel: metric(2, "L/lap", historyLaps), tires: [0, 1, 2, 3].map(() => wearRate === null ? { ...metric(0, "wearFraction/lap", 0), value: null, source: null, unavailableReason: "tyre-wear-off" } : metric(wearRate, "wearFraction/lap", historyLaps)),
    measuredFuelUsed: 2 * historyLaps, fuelUnit: "L", fuelCoverage: "complete", averageLapSeconds, paceLaps: averageLapSeconds === null ? 0 : historyLaps,
    exclusions: [], algorithmVersion: "race-plan-test", revision: 1,
  };
  await client.execute({
    sql: "INSERT INTO strategy_stints(id, session_id, driver_key, ordinal, status, payload) VALUES(?,?,?,?,?,?)",
    args: [stintId, historyId, "local-player", 1, "completed", JSON.stringify(payload)],
  });
  const sessionId = await insertSession(carId, trackId, "ac-evo", undefined, undefined, "mine");
  sessions.push(sessionId);
  return { sessionId, carId, trackId, pi: 0 };
}

interface PacketOptions { sessionType?: string; totalLaps?: number; timed?: boolean; capacity?: number | null; timeLeftMs?: number }

function packet(options: PacketOptions = {}): TelemetryPacket {
  return {
    gameId: "ac-evo",
    FuelCapacity: options.capacity === undefined ? 100 : options.capacity,
    Fuel: 80,
    acEvoIdentity: { carName: "Test car", trackName: "Test track", trackConfiguration: "" },
    acc: { acEvo: { sessionType: options.sessionType ?? "race", isTimedRace: options.timed ?? false, sessionTotalLaps: options.totalLaps ?? 20, sessionTimeLeftMs: options.timeLeftMs ?? 0 } },
  } as unknown as TelemetryPacket;
}

function pitVisit(entryLap: number): PitServiceEvidence {
  return { entryLap, fuelAdded: 40, tyresChanged: four(true), compounds: four("Medium"), energyAdded: null, stationarySeconds: 5, penaltySeconds: null, pitSignal: true };
}

function lap(identity: Identity, lapNumber: number, overrides: Partial<LiveLapInput> = {}): LiveLapInput {
  return {
    sessionId: identity.sessionId, lapId: lapNumber, lapNumber, lapTime: 90, valid: true, classification: "pace" as never,
    gameId: "ac-evo", carId: identity.carId, trackId: identity.trackId, pi: identity.pi, packets: [packet()],
    fuelStart: 80 - 2 * (lapNumber - 1), fuelEnd: 80 - 2 * lapNumber, compounds: four("Medium"), wetness: "dry",
    wearEnd: four(Math.min(0.9, lapNumber * 0.02)), visits: [], recordedAt: NOW, ...overrides,
  };
}

async function runLap(identity: Identity, input: LiveLapInput): Promise<void> {
  processLiveLap(input);
  await flushLiveStrategyQueue(identity.sessionId);
}

async function status(identity: Identity) {
  setActiveStrategySession(identity.sessionId);
  const snapshot = RaceStrategySnapshotSchema.parse(await getRaceStrategySnapshot(identity.sessionId));
  return AutoRacePlanStatusSchema.parse(snapshot.autoPlan);
}

async function autoPlanRows(identity: Identity) {
  const result = await client.execute({ sql: "SELECT id, payload FROM race_plans WHERE car_id = ?", args: [identity.carId] });
  return result.rows.map((row) => RacePlanSchema.parse(JSON.parse(String(row.payload))));
}

async function activeRows(identity: Identity): Promise<number> {
  const result = await client.execute({ sql: "SELECT plan_id FROM active_race_plans WHERE car_id = ?", args: [identity.carId] });
  return result.rows.length;
}

async function keep(planId: string, activate: boolean) {
  return racePlanRoutes.request(`/api/race-plans/${planId}/keep`, {
    method: "POST",
    headers: { "X-Game-Id": "ac-evo", "Content-Type": "application/json" },
    body: JSON.stringify({ activate }),
  });
}

describe("automatic race plan", () => {
  test("snapshot autoPlan is null when the session is not live", async () => {
    const identity = await seedSession();
    setActiveStrategySession(null);
    const snapshot = RaceStrategySnapshotSchema.parse(await getRaceStrategySnapshot(identity.sessionId));
    expect(snapshot.autoPlan).toBeNull();
  });

  test("unavailable for non-race sessions and other games", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1, { packets: [packet({ sessionType: "time_attack" })] }));
    expect(await status(identity)).toMatchObject({ state: "unavailable", reason: "not-race", planId: null });
    expect((await autoPlanRows(identity)).filter((plan) => plan.origin === "auto")).toHaveLength(0);
  });

  test("disabled setting never generates a plan", async () => {
    const identity = await seedSession();
    saveSettings({ ...loadSettings(), autoRacePlanEnabled: false });
    await runLap(identity, lap(identity, 1));
    expect(await status(identity)).toMatchObject({ state: "disabled", reason: null });
    expect((await autoPlanRows(identity)).filter((plan) => plan.origin === "auto")).toHaveLength(0);
  });

  test("a build without the race planner never makes or offers a plan", async () => {
    const identity = await seedSession();
    const flags = featureFlags();
    setFeatureFlags({ ...flags, racePlanner: false });
    try {
      for (const lapNumber of [1, 2, 3, 4]) await runLap(identity, lap(identity, lapNumber));
      expect(await autoPlanRows(identity)).toHaveLength(0);
      expect((await listEvents({ sessionId: identity.sessionId })).filter((event) => event.source === "race-strategy")).toHaveLength(0);
    } finally {
      setFeatureFlags(flags);
    }
  });

  test("waits for race length and fuel capacity", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1, { packets: [packet({ totalLaps: 0 })] }));
    expect(await status(identity)).toMatchObject({ state: "waiting", reason: "race-length" });
    await runLap(identity, lap(identity, 2, { packets: [packet({ capacity: null })] }));
    expect(await status(identity)).toMatchObject({ state: "waiting", reason: "capacity" });
  });

  test("timed race with only invalid laps plans from the shortest completed lap", async () => {
    const identity = await seedSession(2, 0.005, null);
    const timedPacket = packet({ timed: true, timeLeftMs: 30 * 60_000 });
    for (const [lapNumber, lapTime] of [[1, 154], [2, 146], [3, 150]] as const) {
      await insertLap(identity.sessionId, lapNumber, lapTime, false, null, 0, null, null, "track limits", null, null);
      await runLap(identity, lap(identity, lapNumber, { lapTime, valid: false, packets: [timedPacket] }));
    }
    const current = await status(identity);
    expect(current.state).toBe("provisional");
    const [plan] = (await autoPlanRows(identity)).filter((row) => row.origin === "auto");
    expect(plan?.raceLength).toMatchObject({ mode: "time", averageLapSeconds: 146 });
  });

  test("a part of a lap or an invalid lap without a reason does not set the length of a timed race", async () => {
    const identity = await seedSession(2, 0.005, null);
    const timedPacket = packet({ timed: true, timeLeftMs: 30 * 60_000 });
    for (const [lapNumber, lapTime, reason] of [[1, 37.5, "telemetry distance too short"], [2, 100, null], [3, 146, "track limits"]] as const) {
      await insertLap(identity.sessionId, lapNumber, lapTime, false, null, 0, null, null, reason, null, null);
      await runLap(identity, lap(identity, lapNumber, { lapTime, valid: false, packets: [timedPacket] }));
    }
    const [plan] = (await autoPlanRows(identity)).filter((row) => row.origin === "auto");
    expect(plan?.raceLength).toMatchObject({ mode: "time", averageLapSeconds: 146 });
  });

  test("waits for evidence when there is no history for the car and track", async () => {
    const identity = await seedSession(0);
    await runLap(identity, lap(identity, 1));
    const current = await status(identity);
    expect(current).toMatchObject({ state: "waiting", reason: "evidence", planId: null });
    expect(current.missing.length).toBeGreaterThan(0);
    expect((await autoPlanRows(identity)).filter((plan) => plan.origin === "auto")).toHaveLength(0);
    await runLap(identity, lap(identity, 2));
    const events = (await listEvents({ sessionId: identity.sessionId, source: "race-strategy" })).map(toStrategyEvent);
    expect(events.filter((event) => event.eventKey === "strategy-pending")).toHaveLength(1);
  });

  test("failed when the tank cannot cover a race lap", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1, { packets: [packet({ capacity: 1 })] }));
    expect(await status(identity)).toMatchObject({ state: "failed", reason: "no-feasible-plan", planId: null });
    expect((await autoPlanRows(identity)).filter((plan) => plan.origin === "auto")).toHaveLength(0);
  });

  test("adopting a recalculated automatic plan keeps origin auto and leaves active plans empty", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1));
    const { planId } = await status(identity);
    const [auto] = (await autoPlanRows(identity)).filter((plan) => plan.origin === "auto");
    const execution = (await getRacePlanExecution(identity.sessionId))!;
    const recommended = {
      stints: auto!.stints.map((stint) => ({ endLap: stint.endLap, startFuel: stint.startFuel, compounds: stint.compounds, sourceSessionId: null, sourceStintId: null, evidence: null })),
      conditionsSource: [],
      projection: auto!.projection,
      deltaSeconds: 0,
      label: "recalculated",
      tags: ["recommended"],
      stopWindows: [],
      repairAtStop: [],
    };
    await client.execute({
      sql: "UPDATE race_plan_executions SET state = ? WHERE session_id = ?",
      args: [JSON.stringify({ ...execution, active: "recalculated", recalculated: recommended }), identity.sessionId],
    });
    const adopted = await adoptRecalculatedPlan(planId!, { sessionId: identity.sessionId, executionRevision: execution.executionRevision, planUpdatedAt: execution.planUpdatedAt });
    expect(adopted.origin).toBe("auto");
    expect(await activeRows(identity)).toBe(0);
    const stored = (await autoPlanRows(identity)).find((plan) => plan.id === planId);
    expect(stored?.origin).toBe("auto");
  });

  test("provisional plan is auto-origin, session-linked, not active and hidden from lists", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1));
    const current = await status(identity);
    expect(current.state).toBe("provisional");
    expect(current.planId).not.toBeNull();
    const [auto] = (await autoPlanRows(identity)).filter((plan) => plan.origin === "auto");
    expect(auto?.id).toBe(current.planId!);
    expect(await activeRows(identity)).toBe(0);
    const session = await client.execute({ sql: "SELECT plan_id FROM session_race_plans WHERE session_id = ?", args: [identity.sessionId] });
    expect(String(session.rows[0]?.plan_id)).toBe(auto!.id);
    expect((await listRacePlans("ac-evo")).some((plan) => plan.id === auto!.id)).toBe(false);
    const events = (await listEvents({ sessionId: identity.sessionId, source: "race-strategy" })).map(toStrategyEvent);
    expect(events.filter((event) => event.eventKey === "auto-plan-ready")).toHaveLength(1);
  });

  test("regenerates in place each lap and locks at the pit window or pit visit", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1));
    const first = await status(identity);
    await runLap(identity, lap(identity, 2));
    const second = await status(identity);
    expect(second.planId).toBe(first.planId);
    expect(second).toMatchObject({ state: "provisional", generatedLap: 2 });
    await runLap(identity, lap(identity, 3, { visits: [pitVisit(3)] }));
    expect((await status(identity)).state).toBe("locked");
    await runLap(identity, lap(identity, 4));
    expect((await status(identity)).generatedLap).toBe(2);
  });

  test("zero tyre wear: fuel-only provisional plan, then locks at the threshold on fuel laps", async () => {
    const provisional = await seedSession(AUTO_PLAN_LOCK_LAPS - 1, 0);
    await runLap(provisional, lap(provisional, 1, { wearEnd: four(0) }));
    expect(await status(provisional)).toMatchObject({ state: "provisional", measuredLaps: { fuel: AUTO_PLAN_LOCK_LAPS - 1, tires: AUTO_PLAN_LOCK_LAPS - 1 } });
    expect((await status(provisional)).planId).not.toBeNull();
    const locked = await seedSession(AUTO_PLAN_LOCK_LAPS, 0);
    await runLap(locked, lap(locked, 1, { wearEnd: four(0) }));
    expect(await status(locked)).toMatchObject({ state: "locked", missing: [] });
  });

  test("missing tyre rates still plan on fuel when fuel and pace exist", async () => {
    const identity = await seedSession(AUTO_PLAN_LOCK_LAPS - 1, null);
    await runLap(identity, lap(identity, 1, { wearEnd: four(0) }));
    expect(await status(identity)).toMatchObject({ state: "provisional", missing: [] });
  });

  test("locks immediately when history already has the lock threshold of measured laps", async () => {
    const identity = await seedSession(AUTO_PLAN_LOCK_LAPS);
    await runLap(identity, lap(identity, 1));
    expect(await status(identity)).toMatchObject({ state: "locked", measuredLaps: { fuel: AUTO_PLAN_LOCK_LAPS, tires: AUTO_PLAN_LOCK_LAPS } });
  });

  test("status survives a restart because it is read from storage", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1));
    const before = await status(identity);
    clearPaceEvidenceCache();
    setActiveStrategySession(null);
    expect(await status(identity)).toEqual(before);
  });

  test("keep route: 404 unknown, 409 driver plan, promotes auto plan in place", async () => {
    const identity = await seedSession();
    expect((await keep("missing-plan", false)).status).toBe(404);
    await runLap(identity, lap(identity, 1));
    const { planId } = await status(identity);
    const kept = await keep(planId!, true);
    expect(kept.status).toBe(200);
    expect(RacePlanSchema.parse(await kept.json())).toMatchObject({ id: planId, origin: "driver" });
    expect(await activeRows(identity)).toBe(1);
    expect((await listRacePlans("ac-evo")).some((plan) => plan.id === planId)).toBe(true);
    const again = await keep(planId!, false);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: "RACE_PLAN_NOT_AUTOMATIC" });
    expect((await status(identity)).state).toBe("kept");
  });

  test("keep without activate leaves no active plan", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1));
    const { planId } = await status(identity);
    expect((await keep(planId!, false)).status).toBe(200);
    expect(await activeRows(identity)).toBe(0);
  });

  test("driver-origin save is rejected", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1));
    const [auto] = (await autoPlanRows(identity)).filter((plan) => plan.origin === "auto");
    const { id: _id, createdAt: _c, updatedAt: _u, ...input } = auto as RacePlan;
    const response = await racePlanRoutes.request("/api/race-plans", {
      method: "POST",
      headers: { "X-Game-Id": "ac-evo", "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, origin: "auto" }),
    });
    expect(response.status).toBe(400);
  });

  test("a driver plan chosen mid-session replaces the automatic plan", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1));
    const { planId } = await status(identity);
    const [auto] = (await autoPlanRows(identity)).filter((plan) => plan.origin === "auto");
    const driver = RacePlanSchema.parse({ ...auto, id: `driver-${randomUUID()}`, origin: "driver", name: "Driver plan" });
    planIds.add(driver.id);
    await client.execute({
      sql: "INSERT INTO race_plans(id, game_id, car_id, track_id, pi, created_at, updated_at, payload, derived_from) VALUES(?,?,?,?,?,?,?,?,NULL)",
      args: [driver.id, driver.gameId, driver.carId, driver.trackId, driver.pi, driver.createdAt, driver.updatedAt, JSON.stringify(driver)],
    });
    await client.execute({
      sql: "UPDATE session_race_plans SET plan_id = ?, driver_key = 'local-player', payload = ? WHERE session_id = ?",
      args: [driver.id, JSON.stringify(driver), identity.sessionId],
    });
    await runLap(identity, lap(identity, 2));
    const replaced = await status(identity);
    expect(replaced).toMatchObject({ state: "replaced", planId: driver.id });
    expect(replaced.planId).not.toBe(planId);
  });
  test("auto write never overwrites a driver plan captured first", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1));
    const [auto] = (await autoPlanRows(identity)).filter((plan) => plan.origin === "auto");
    const other = await seedSession();
    const driver = RacePlanSchema.parse({ ...auto, id: `driver-${randomUUID()}`, origin: "driver", name: "Driver plan", carId: other.carId, trackId: other.trackId });
    planIds.add(driver.id);
    await client.execute({
      sql: "INSERT INTO race_plans(id, game_id, car_id, track_id, pi, created_at, updated_at, payload, derived_from) VALUES(?,?,?,?,?,?,?,?,NULL)",
      args: [driver.id, driver.gameId, driver.carId, driver.trackId, driver.pi, driver.createdAt, driver.updatedAt, JSON.stringify(driver)],
    });
    await client.execute({
      sql: "INSERT INTO session_race_plans(session_id, plan_id, driver_key, captured_at, payload) VALUES(?,?,?,?,?)",
      args: [other.sessionId, driver.id, "local-player", NOW, JSON.stringify(driver)],
    });
    const late = RacePlanSchema.parse({ ...auto, id: `auto-${randomUUID()}`, carId: other.carId, trackId: other.trackId });
    const tx = await client.transaction("write");
    let saved: boolean;
    try {
      saved = await saveAutoPlanInTransaction(tx, other.sessionId, late, true, NOW);
      await tx.commit();
    } finally {
      tx.close();
    }
    expect(saved).toBe(false);
    const row = await client.execute({ sql: "SELECT plan_id FROM session_race_plans WHERE session_id = ?", args: [other.sessionId] });
    expect(String(row.rows[0]?.plan_id)).toBe(driver.id);
    const orphan = await client.execute({ sql: "SELECT 1 FROM race_plans WHERE id = ?", args: [late.id] });
    expect(orphan.rows).toHaveLength(0);
  });

  test("capturing the active driver plan replaces an automatic session plan", async () => {
    const identity = await seedSession();
    await runLap(identity, lap(identity, 1));
    const [auto] = (await autoPlanRows(identity)).filter((plan) => plan.origin === "auto");
    const driver = RacePlanSchema.parse({ ...auto, id: `driver-${randomUUID()}`, origin: "driver", name: "Driver plan" });
    planIds.add(driver.id);
    await client.execute({
      sql: "INSERT INTO race_plans(id, game_id, car_id, track_id, pi, created_at, updated_at, payload, derived_from) VALUES(?,?,?,?,?,?,?,?,NULL)",
      args: [driver.id, driver.gameId, driver.carId, driver.trackId, driver.pi, driver.createdAt, driver.updatedAt, JSON.stringify(driver)],
    });
    await client.execute({
      sql: "INSERT INTO active_race_plans(game_id, car_id, track_id, plan_id) VALUES(?,?,?,?)",
      args: [driver.gameId, driver.carId, driver.trackId, driver.id],
    });
    expect(await captureSessionRacePlan({ sessionId: identity.sessionId, driverKey: "local-player", gameId: "ac-evo", carId: identity.carId, trackId: identity.trackId, pi: null })).toBe(true);
    const row = await client.execute({ sql: "SELECT plan_id FROM session_race_plans WHERE session_id = ?", args: [identity.sessionId] });
    expect(String(row.rows[0]?.plan_id)).toBe(driver.id);
    await client.execute({ sql: "DELETE FROM active_race_plans WHERE plan_id = ?", args: [driver.id] });
  });

  test("mixed tyre evidence keeps real wear instead of the fuel-only fallback", async () => {
    const identity = await seedSession(2, 0.05);
    const otherStint = `auto-no-tyres-${randomUUID()}`;
    const history = await client.execute({ sql: "SELECT id, session_id, payload FROM strategy_stints st WHERE st.session_id IN (SELECT id FROM sessions WHERE car_id = ?)", args: [identity.carId] });
    const base = JSON.parse(String(history.rows[0]!.payload));
    const noTyres = { ...base, id: otherStint, ordinal: 2, tires: four({ ...metric(0, "wearFraction/lap", 0), value: null, source: null, unavailableReason: "tyre-wear-off" }) };
    await client.execute({
      sql: "INSERT INTO strategy_stints(id, session_id, driver_key, ordinal, status, payload) VALUES(?,?,?,?,?,?)",
      args: [otherStint, history.rows[0]!.session_id, "local-player", 2, "completed", JSON.stringify(noTyres)],
    });
    const report = await getRacePlanGenerationReport({ gameId: "ac-evo", carId: identity.carId, trackId: identity.trackId, weather: "any", liveSessionId: identity.sessionId, fuelOnly: true });
    expect(report.baseline?.tires[0]?.value).toBeCloseTo(0.05, 5);
  });
});
