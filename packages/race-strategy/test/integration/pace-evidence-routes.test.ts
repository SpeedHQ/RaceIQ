import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { client, db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import {
  clearPaceEvidenceCache,
  clearSessionForecast,
  deleteRacePlan,
  LAP_CONDITIONS_DERIVATION_VERSION,
  racePlanRoutes,
  rememberSessionForecast,
} from "@raceiq/race-strategy-core/server";
import { initStrategyTestAdapters } from "../support/init";

initStrategyTestAdapters();

interface Identity {
  gameId: "acc" | "lmu";
  carId: string;
  trackId: string;
  pi: number;
}

interface RankedPlanResponse {
  stints: {
    endLap: number;
    sourceSessionId: number | null;
    sourceStintId: string | null;
    sourceStints?: { sessionId: number; stintId: string }[];
  }[];
  conditionsSource: ("forecast" | "driver" | "default")[];
  projection: {
    raceSeconds: number | null;
    laps: number;
    stops: number;
    pitSeconds: number;
    marginSeconds: number;
    confidence: "measured" | "low";
    basis: "race-time" | "fewest-stops";
  };
  deltaSeconds: number;
  label: string;
  tags: string[];
}

interface OptimizeResponse {
  plans: RankedPlanResponse[];
  forecastSource: "game" | "none";
}

interface PaceEvidenceResponse {
  cells: {
    compound: string | null;
    wetness: string;
    baseLapSeconds: number;
    wearSlope: number | null;
    fuelSlope: number | null;
    laps: number;
    validLaps: number;
    standardError: number;
    confidence: "measured" | "low";
  }[];
  pitTime: {
    inLapLossSeconds: number;
    outLapLossSeconds: number;
    laneLossSeconds: number;
    serviceBaseSeconds: number;
    fuelSecondsPerUnit: number;
    tyreChangeSeconds: number;
    energySecondsPerFraction: number;
    serviceComposition: "sum" | "max";
    standardError: number;
    stops: number;
    source: "measured" | "settings";
  };
  asOf: string;
  backfill: { pending: number; done: boolean };
}

const sessions: number[] = [];
const plans: string[] = [];

beforeEach(() => {
  clearPaceEvidenceCache();
  clearSessionForecast();
});

afterEach(async () => {
  for (const id of plans.splice(0)) await deleteRacePlan(id);
  for (const id of sessions.splice(0)) await deleteSession(id);
  clearPaceEvidenceCache();
  clearSessionForecast();
});

function identity(gameId: Identity["gameId"] = "acc"): Identity {
  const suffix = randomUUID();
  return { gameId, carId: `pace-car-${suffix}`, trackId: `pace-track-${suffix}`, pi: 800 };
}

function headers(gameId = "acc"): Record<string, string> {
  return { "content-type": "application/json", "X-Game-Id": gameId };
}

function optimizeInput(key: Identity, overrides: Record<string, unknown> = {}) {
  return {
    name: "Optimize route test",
    gameId: key.gameId,
    carId: key.carId,
    trackId: key.trackId,
    pi: key.pi,
    totalLaps: 60,
    fuelUnit: "L",
    weather: "dry",
    notes: "",
    generation: { fuelCapacity: 32, fuelReserve: 0, energyReserveFraction: 0 },
    stints: [{
      endLap: 60,
      startFuel: null,
      compounds: ["Medium", "Medium", "Medium", "Medium"],
      sourceSessionId: null,
      sourceStintId: null,
    }],
    ...overrides,
  };
}

function postOptimize(body: unknown, gameId = "acc") {
  return racePlanRoutes.request("/api/race-plans/optimize", {
    method: "POST",
    headers: headers(gameId),
    body: JSON.stringify(body),
  });
}

function metric(value: number, unit: string) {
  return { value, unit, eligibleLaps: 10, source: "history", provisional: false, unavailableReason: null };
}

async function seedBaseline(key: Identity): Promise<number> {
  const sessionId = await insertSession(key.carId, key.trackId, key.gameId, undefined, undefined, "mine");
  sessions.push(sessionId);
  const stintId = `baseline-${sessionId}`;
  const payload = {
    id: stintId,
    sessionId,
    driverKey: "local-player",
    ordinal: 1,
    status: "completed",
    gameId: key.gameId,
    trackId: key.trackId,
    carId: key.carId,
    pi: key.pi,
    compounds: ["Medium", "Medium", "Medium", "Medium"],
    compatibility: {
      fuelSemanticVersion: "fuel-v1",
      tireSemanticVersions: ["tire-v1", "tire-v1", "tire-v1", "tire-v1"],
      virtualEnergySemanticVersion: key.gameId === "lmu" ? "energy-v1" : null,
      setupKey: "setup-1",
      conditions: { weather: "dry", airTemperatureC: 25, trackTemperatureC: 30 },
    },
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: "2026-01-01T00:15:00.000Z",
    firstLapNumber: 1,
    lastLapNumber: 10,
    boundary: { reason: "pit-visit", confidence: "observed" },
    completedLaps: 10,
    fuel: metric(1, "L/lap"),
    tires: [0, 1, 2, 3].map(() => metric(0.01, "wearFraction/lap")),
    ...(key.gameId === "lmu" ? { virtualEnergy: metric(0.03, "energyFraction/lap") } : {}),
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
  return sessionId;
}

async function seedLapConditions(sessionId: number, key: Identity, count: number): Promise<void> {
  const lapRows = Array.from({ length: count }, (_, index) => {
    const wear = index * 0.003;
    return {
      sessionId,
      lapNumber: index + 1,
      lapTime: 90 + 10 * wear,
      isValid: true,
      classification: "pace" as never,
    };
  });
  const inserted = await db.insert(laps).values(lapRows).returning({ id: laps.id }).all();
  const now = new Date().toISOString();
  const placeholders = inserted.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",");
  const args: (string | number)[] = [];
  inserted.forEach((row, index) => {
    const wear = index * 0.003;
    const lapSeconds = 90 + 10 * wear;
    const wearJson = JSON.stringify([wear, wear, wear, wear]);
    args.push(
      row.id, sessionId, key.gameId, key.carId, key.trackId, key.pi, lapSeconds, 1,
      "pace", JSON.stringify(["Medium", "Medium", "Medium", "Medium"]), "dry",
      0, 0, "L", wearJson, wearJson, now, "ok", LAP_CONDITIONS_DERIVATION_VERSION, 0,
    );
  });
  await client.execute({
    sql: `INSERT INTO lap_conditions(
      lap_id, session_id, game_id, car_id, track_id, pi, lap_seconds, valid, classification,
      compounds, wetness, fuel_start, fuel_end, fuel_unit, wear_start, wear_end,
      recorded_at, status, derivation_version, damaged
    ) VALUES ${placeholders}`,
    args,
  });
}

async function seedPitStops(sessionId: number, key: Identity): Promise<void> {
  const now = new Date().toISOString();
  const rows = [
    { lap: 1, fuelAdded: 0, tyres: [true, true, true, true] },
    { lap: 2, fuelAdded: 10, tyres: [false, false, false, false] },
    { lap: 3, fuelAdded: 20, tyres: [true, true, true, true] },
  ];
  const placeholders = rows.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",");
  const args: (string | number)[] = [];
  for (const row of rows) {
    args.push(
      sessionId, row.lap, key.gameId, key.carId, key.trackId, key.pi,
      90, "stint-median", 98, 107, 8, 17, 5, "out-lap", 25,
      row.fuelAdded, JSON.stringify(row.tyres), 0, now,
    );
  }
  await client.execute({
    sql: `INSERT INTO pit_stop_measurements(
      session_id, lap, game_id, car_id, track_id, pi,
      reference_lap_seconds, reference_source, in_lap_seconds, out_lap_seconds,
      in_lap_loss_seconds, out_lap_loss_seconds, stationary_seconds, stationary_in,
      total_loss_seconds, fuel_added, tyres_changed, energy_added, recorded_at
    ) VALUES ${placeholders}`,
    args,
  });
}

async function seedMeasuredEvidence(key: Identity): Promise<number> {
  const sessionId = await seedBaseline(key);
  await seedLapConditions(sessionId, key, 20);
  await seedPitStops(sessionId, key);
  return sessionId;
}

describe("pace-evidence and optimize routes", () => {
  test("returns fitted evidence, S1 plans with source refs, forecast source, and S14 limit failures", async () => {
    const key = identity();
    const sessionId = await seedMeasuredEvidence(key);
    const query = `/api/race-strategy/pace-evidence?carId=${encodeURIComponent(key.carId)}&trackId=${encodeURIComponent(key.trackId)}&pi=${key.pi}`;

    const evidenceResponse = await racePlanRoutes.request(query, { headers: { "X-Game-Id": key.gameId } });
    expect(evidenceResponse.status).toBe(200);
    const evidence = await evidenceResponse.json() as PaceEvidenceResponse;
    expect(evidence.cells).toHaveLength(1);
    const cell = evidence.cells[0]!;
    expect(cell.compound).toBe("Medium");
    expect(cell.wetness).toBe("dry");
    expect(cell.baseLapSeconds).toBeCloseTo(90, 5);
    expect(cell.wearSlope).toBeCloseTo(10, 5);
    expect(cell.fuelSlope).toBeNull();
    expect(cell.laps).toBe(20);
    expect(cell.validLaps).toBe(20);
    expect(cell.confidence).toBe("measured");
    expect(evidence.pitTime.source).toBe("measured");
    expect(evidence.pitTime.laneLossSeconds).toBeCloseTo(20, 5);
    expect(evidence.pitTime.serviceBaseSeconds).toBeCloseTo(5, 5);
    expect(evidence.pitTime.fuelSecondsPerUnit).toBeCloseTo(0, 5);
    expect(evidence.pitTime.tyreChangeSeconds).toBeCloseTo(0, 5);
    expect(evidence.pitTime.energySecondsPerFraction).toBeCloseTo(0, 5);
    expect(evidence.pitTime.standardError).toBeCloseTo(0, 4);
    expect(evidence.pitTime.stops).toBe(3);
    expect(evidence.pitTime.serviceComposition).toBe("sum");
    expect(typeof evidence.asOf).toBe("string");
    expect(evidence.backfill.done).toBe(evidence.backfill.pending === 0);

    const optimizedResponse = await postOptimize({ input: optimizeInput(key) }, key.gameId);
    expect(optimizedResponse.status).toBe(200);
    const optimized = await optimizedResponse.json() as OptimizeResponse;
    expect(optimized.forecastSource).toBe("none");
    expect(optimized.plans).toHaveLength(4);
    const recommended = optimized.plans[0]!;
    expect(recommended.label.startsWith("2 stops")).toBe(true);
    expect(recommended.stints.map((stint) => stint.endLap)).toEqual([20, 40, 60]);
    expect(recommended.projection.raceSeconds).toBeCloseTo(5507, 1);
    expect(recommended.projection.pitSeconds).toBeCloseTo(50, 1);
    expect(recommended.projection.basis).toBe("race-time");
    expect(recommended.projection.confidence).toBe("measured");
    expect(recommended.tags).toContain("recommended");
    expect(recommended.tags).toContain("fastest");
    for (const stint of recommended.stints) {
      expect(stint.sourceSessionId).toBeNull();
      expect(stint.sourceStints).toEqual([{ sessionId, stintId: `baseline-${sessionId}` }]);
    }

    rememberSessionForecast(sessionId, {
      gameId: "acc",
      acc: { rainIntensityIn10min: 0, rainIntensityIn30min: 0 },
    } as unknown as TelemetryPacket);
    const forecastResponse = await postOptimize({ input: optimizeInput(key), sessionId }, key.gameId);
    expect(forecastResponse.status).toBe(200);
    const forecast = await forecastResponse.json() as OptimizeResponse;
    expect(forecast.forecastSource).toBe("game");
    expect(forecast.plans.some((plan) => plan.conditionsSource.includes("forecast"))).toBe(true);

    const limitedResponse = await postOptimize({ input: optimizeInput(key, { maxPitStops: 0, generation: { fuelCapacity: 10, fuelReserve: 0, energyReserveFraction: 0 } }) }, key.gameId);
    expect(limitedResponse.status).toBe(422);
    const limited = await limitedResponse.json() as { code: string; limit: string | null; constraint: string | null; error: string };
    expect(limited.code).toBe("RACE_PLAN_INFEASIBLE");
    expect(limited.limit).toBe("maxPitStops");
    expect(limited.constraint).toBe("fuel");
    expect(limited.error).toContain("maxPitStops");
  });

  test("E3 the LMU forecast reaches the plan of a timed race through the race length", async () => {
    const key = identity("lmu");
    const sessionId = await seedMeasuredEvidence(key);
    const node = { rainChance: 0, sky: 1, temperature: 24 };
    rememberSessionForecast(sessionId, {
      gameId: "lmu",
      lmu: { weatherForecast: { race: { START: node, NODE_25: node, NODE_50: node, NODE_75: node, FINISH: node } } },
    } as unknown as TelemetryPacket);
    const input = optimizeInput(key, { totalLaps: 30 });
    const optimize = async (raceLength: Record<string, unknown>) => {
      const response = await postOptimize({ input: { ...input, stints: [{ ...input.stints[0]!, endLap: 30 }], raceLength }, sessionId }, key.gameId);
      const text = await response.text();
      expect(response.status, text).toBe(200);
      return JSON.parse(text) as OptimizeResponse;
    };
    expect((await optimize({ mode: "laps" })).forecastSource).toBe("none");
    const timed = await optimize({ mode: "time", durationSeconds: 2_700, averageLapSeconds: 90 });
    expect(timed.forecastSource).toBe("game");
    expect(timed.plans[0]!.conditionsSource.every((source) => source === "forecast")).toBe(true);
  });

  test("cold start returns empty cells with settings pit time and a fewest-stops fallback", async () => {
    const key = identity();
    await seedBaseline(key);
    const query = `/api/race-strategy/pace-evidence?carId=${encodeURIComponent(key.carId)}&trackId=${encodeURIComponent(key.trackId)}&pi=${key.pi}`;
    const evidenceResponse = await racePlanRoutes.request(query, { headers: { "X-Game-Id": key.gameId } });
    expect(evidenceResponse.status).toBe(200);
    const evidence = await evidenceResponse.json() as PaceEvidenceResponse;
    expect(evidence.cells).toEqual([]);
    expect(evidence.pitTime.source).toBe("settings");
    expect(evidence.pitTime.stops).toBe(0);
    expect(evidence.pitTime.laneLossSeconds).toBeCloseTo(20, 5);
    expect(evidence.pitTime.serviceBaseSeconds).toBeCloseTo(5, 5);
    expect(evidence.pitTime.standardError).toBeCloseTo(6.25, 5);

    const optimizedResponse = await postOptimize({ input: optimizeInput(key) }, key.gameId);
    expect(optimizedResponse.status).toBe(200);
    const optimized = await optimizedResponse.json() as OptimizeResponse;
    expect(optimized.forecastSource).toBe("none");
    expect(optimized.plans.length).toBeGreaterThan(0);
    const fallback = optimized.plans[0]!;
    expect(fallback.projection.basis).toBe("fewest-stops");
    expect(fallback.projection.raceSeconds).toBeNull();
    expect(fallback.projection.confidence).toBe("low");
    expect(fallback.projection.pitSeconds).toBeCloseTo(25, 5);
    expect(fallback.projection.stops).toBe(1);
  });

  test("rejects invalid pit-stop limits, missing or mismatched game headers, and malformed pace queries", async () => {
    const key = identity();
    const minMaxResponse = await postOptimize({
      input: optimizeInput(key, { minPitStops: 2, maxPitStops: 1 }),
    }, key.gameId);
    expect(minMaxResponse.status).toBe(400);
    expect(await minMaxResponse.json()).toEqual({
      error: "Minimum pit stops cannot exceed maximum pit stops",
      code: "INVALID_RACE_PLAN",
      field: "minPitStops",
    });

    const missingHeader = await racePlanRoutes.request("/api/race-plans/optimize", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ input: optimizeInput(key) }),
    });
    expect(missingHeader.status).toBe(400);
    expect((await missingHeader.json() as { code: string }).code).toBe("INVALID_RACE_PLAN");

    const mismatchedHeader = await postOptimize({ input: optimizeInput(key) }, "fm-2023");
    expect(mismatchedHeader.status).toBe(400);
    expect((await mismatchedHeader.json() as { code: string }).code).toBe("INVALID_RACE_PLAN");

    const missingGame = await racePlanRoutes.request(
      `/api/race-strategy/pace-evidence?carId=${key.carId}&trackId=${key.trackId}`,
    );
    expect(missingGame.status).toBe(400);
    expect(await missingGame.json()).toEqual({ error: "Valid X-Game-Id is required", code: "INVALID_STRATEGY_REQUEST" });

    const invalidPi = await racePlanRoutes.request(
      `/api/race-strategy/pace-evidence?carId=${key.carId}&trackId=${key.trackId}&pi=abc`,
      { headers: { "X-Game-Id": key.gameId } },
    );
    expect(invalidPi.status).toBe(400);
    expect((await invalidPi.json() as { code: string }).code).toBe("INVALID_STRATEGY_REQUEST");

    const blankCar = await racePlanRoutes.request(
      `/api/race-strategy/pace-evidence?carId=&trackId=${key.trackId}`,
      { headers: { "X-Game-Id": key.gameId } },
    );
    expect(blankCar.status).toBe(400);
    expect((await blankCar.json() as { code: string }).code).toBe("INVALID_STRATEGY_REQUEST");

    const coldStart = await racePlanRoutes.request(
      `/api/race-strategy/pace-evidence?carId=${key.carId}&trackId=${key.trackId}&pi=null`,
      { headers: { "X-Game-Id": key.gameId } },
    );
    expect(coldStart.status).toBe(200);
    expect((await coldStart.json() as PaceEvidenceResponse).cells).toEqual([]);
  });

  test("persists optional projection and derivedFrom fields through save routes", async () => {
    const key = identity();
    const projection = {
      raceSeconds: 5507,
      laps: 60,
      stops: 2,
      pitSeconds: 50,
      marginSeconds: 1.6,
      confidence: "measured" as const,
      basis: "race-time" as const,
    };
    const derivedFrom = { planId: "original-plan", sessionId: 1, lap: 2, reason: "early-stop" as const };
    const planInput = {
      name: "Persisted projection",
      gameId: key.gameId,
      carId: key.carId,
      trackId: key.trackId,
      pi: key.pi,
      totalLaps: 60,
      fuelUnit: "L",
      weather: "dry",
      notes: "",
      stints: [{
        endLap: 60,
        startFuel: null,
        compounds: ["Medium", "Medium", "Medium", "Medium"],
        sourceSessionId: null,
        sourceStintId: null,
      }],
    };
    const createdResponse = await racePlanRoutes.request("/api/race-plans", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ ...planInput, projection, derivedFrom }),
    });
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as {
      id: string;
      projection?: typeof projection | null;
      derivedFrom?: typeof derivedFrom | null;
    };
    plans.push(created.id);
    expect(created.projection).toEqual(projection);
    expect(created.derivedFrom).toEqual(derivedFrom);

    const nextProjection = { ...projection, raceSeconds: 5512, stops: 1, basis: "fewest-stops" as const };
    const updatedResponse = await racePlanRoutes.request(`/api/race-plans/${created.id}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ ...planInput, projection: nextProjection, derivedFrom: null }),
    });
    expect(updatedResponse.status).toBe(200);
    const updated = await updatedResponse.json() as {
      projection?: typeof projection | null;
      derivedFrom?: typeof derivedFrom | null;
    };
    expect(updated.projection).toEqual(nextProjection);
    expect(updated.derivedFrom).toBeNull();
  });
});
