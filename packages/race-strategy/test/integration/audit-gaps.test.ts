import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { ServerWebSocket } from "bun";
import { initStrategyTestAdapters } from "../support/init";
import { parseForzaPacket } from "@raceiq/game-fm-2023/parser";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { PitEstimateRecord, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { insertSession, deleteSession } from "@raceiq/backend-core/db/session-queries";
import { client, db } from "@raceiq/db";
import { laps } from "@raceiq/db/schema";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import {
  admitStrategyObservation,
  aggregateLapMetrics,
  closeStrategyStint,
  createRacePlan,
  deleteRacePlan,
  getStrategyBaseline,
  persistStrategyLapMetrics,
  racePlanRoutes,
  savePitEstimate,
  setActiveRacePlan,
  StintMetricAccumulator,
  STRATEGY_ALGORITHM_VERSION,
  strategyContext,
  strategySessionRoutes,
} from "@raceiq/race-strategy-core/server";

import { getActivePlanFuelReserve } from "@raceiq/race-strategy-core/server/active-plan-reserve";
import { getStrategyStint } from "@raceiq/race-strategy-core/server/strategy-queries";

initStrategyTestAdapters();

const sessions: number[] = [];
const plans: string[] = [];
afterEach(async () => {
  for (const id of plans.splice(0)) await deleteRacePlan(id);
  for (const id of sessions.splice(0)) await deleteSession(id);
});

function packet(fuel: number, wear = 0.1, timestamp = 1_000): TelemetryPacket {
  const data = Buffer.alloc(331);
  data.writeInt32LE(1, 0); data.writeUInt32LE(timestamp, 4);
  data.writeInt32LE(642, 212); data.writeInt32LE(800, 220); data.writeInt32LE(5, 327);
  data.writeFloatLE(fuel, 276); data.writeFloatLE(timestamp / 10, 280);
  data.writeFloatLE(timestamp / 1_000, 292); data.writeFloatLE(timestamp / 1_000, 296);
  data.writeUInt16LE(1, 300);
  for (const offset of [311, 315, 319, 323]) data.writeFloatLE(wear, offset);
  return parseForzaPacket(data)!;
}

async function session(): Promise<number> {
  const id = await insertSession("642", "5", "fm-2023", undefined, undefined, "mine");
  sessions.push(id);
  return id;
}

async function completedStint(sessionId: number): Promise<StintMetricAccumulator> {
  const driverKey = "audit-driver";
  const acc = new StintMetricAccumulator({ ...strategyContext(packet(0.8)), id: `audit-stint-${sessionId}`, sessionId, driverKey, ordinal: 1, startedAt: "2025-01-01T00:00:00.000Z" });
  for (let lap = 1; lap <= 3; lap++) {
    const row = await db.insert(laps).values({ sessionId, lapNumber: lap, lapTime: 60, isValid: true }).returning({ id: laps.id }).get();
    const contribution = aggregateLapMetrics([packet(0.8), packet(0.78, 0.108, 2_000)], { valid: true, lapTimeSeconds: 60, fuelUnit: "tankFraction", allowContinuousWear: true });
    const summary = acc.add(lap, contribution);
    await persistStrategyLapMetrics({ sessionId, driverKey, lapId: row.id, stintId: summary.id, algorithmVersion: STRATEGY_ALGORITHM_VERSION, contribution }, summary, acc.totals());
  }
  await closeStrategyStint(acc.close("pit-visit", "observed", "2025-01-01T00:10:00.000Z"));
  return acc;
}

function estimate(summary: StintSummary, baseline: PitEstimateRecord["baseline"], sourceOrder: { epochOrdinal: number; sequence: number }): PitEstimateRecord {
  return {
    id: `audit-estimate-${summary.id}`, sessionId: summary.sessionId, driverKey: summary.driverKey, stintId: summary.id,
    gameId: summary.gameId, trackId: summary.trackId, carId: summary.carId, pi: summary.pi, compounds: summary.compounds,
    observedAt: "2025-01-01T00:00:00.000Z", sourceOrder, sourceCoordinate: { epoch: "native", domain: "session", milliseconds: 0 }, trigger: "lap-completed",
    pitInLaps: 4, estimatedPitTime: { sessionElapsedSeconds: 300 }, limitedBy: "fuel", tyreChangeSuggestion: "not-indicated", fuelChangeSuggestion: "consider-refuel",
    fuel: summary.fuel, tires: summary.tires, sourceSnapshot: { fuelRemaining: 0.4, fuelUnit: "tankFraction", wear: [0.1, 0.1, 0.1, 0.1], lapId: null },
    compatibility: summary.compatibility, baseline, algorithmVersion: STRATEGY_ALGORITHM_VERSION,
  };
}

const gameHeaders = { "X-Game-Id": "fm-2023" };

describe("audit gaps: strategy session routes", () => {
  test("compact pit-estimates strips baseline; full page keeps it", async () => {
    const id = await session();
    const acc = await completedStint(id);
    const summary = acc.snapshot();
    const baseline = await getStrategyBaseline(summary);
    expect(baseline).not.toBeNull();
    await savePitEstimate(estimate(summary, baseline, await admitStrategyObservation(id, "epoch", "1")));

    const full = await strategySessionRoutes.request(`/api/sessions/${id}/pit-estimates`, { headers: gameHeaders });
    const fullBody = await full.json() as { estimates: PitEstimateRecord[] };
    expect(fullBody.estimates).toHaveLength(1);
    expect(fullBody.estimates[0]?.baseline).not.toBeNull();

    for (const flag of ["1", "true"]) {
      const compact = await strategySessionRoutes.request(`/api/sessions/${id}/pit-estimates?compact=${flag}`, { headers: gameHeaders });
      expect(compact.status).toBe(200);
      const body = await compact.json() as { estimates: PitEstimateRecord[] };
      expect(body.estimates).toHaveLength(1);
      expect(body.estimates[0]?.baseline).toBeNull();
    }
  });

  test("getStrategyStint returns the stint for a valid id and null otherwise", async () => {
    const id = await session();
    const other = await session();
    const acc = await completedStint(id);
    const expected = acc.snapshot();
    const found = await getStrategyStint(id, expected.id);
    expect(found?.id).toBe(expected.id);
    expect(found?.sessionId).toBe(id);
    expect(await getStrategyStint(id, "absent-stint")).toBeNull();
    expect(await getStrategyStint(other, expected.id)).toBeNull();
  });

  test("strategy-baseline route: 200 for existing stint, 404 for missing stint", async () => {
    const id = await session();
    const acc = await completedStint(id);
    const ok = await strategySessionRoutes.request(`/api/sessions/${id}/strategy-baseline?stintId=${acc.snapshot().id}`, { headers: gameHeaders });
    expect(ok.status).toBe(200);
    const missing = await strategySessionRoutes.request(`/api/sessions/${id}/strategy-baseline?stintId=absent-stint`, { headers: gameHeaders });
    expect(missing.status).toBe(404);
  });
});

describe("audit gaps: race-plans-updated broadcast", () => {
  const received: Array<Record<string, unknown>> = [];
  const socket = { data: {}, send: (message: string) => { received.push(JSON.parse(message) as Record<string, unknown>); } } as unknown as ServerWebSocket<never>;
  beforeAll(() => { wsManager.addClient(socket); });
  afterEach(() => { received.length = 0; });

  const updates = () => received.filter((message) => message.type === "race-plans-updated");
  const json = (method: string, body: unknown) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const input = (carId: string) => ({
    name: "Broadcast", gameId: "fm-2023", carId, trackId: "5", pi: null, totalLaps: 2, fuelUnit: "tankFraction", notes: "",
    stints: [{ endLap: 2, startFuel: null, compounds: [null, null, null, null], sourceSessionId: null, sourceStintId: null }],
  });

  test("create, update, set-active, and delete each broadcast exactly once", async () => {
    const created = await racePlanRoutes.request("/api/race-plans", json("POST", input("audit-ws-car")));
    expect(created.status).toBe(201);
    const plan = await created.json() as { id: string; gameId: string; carId: string; trackId: string };
    plans.push(plan.id);
    expect(updates()).toEqual([{ type: "race-plans-updated", gameId: "fm-2023" }]);

    received.length = 0;
    expect((await racePlanRoutes.request(`/api/race-plans/${plan.id}`, json("PUT", { ...input("audit-ws-car"), name: "Renamed" }))).status).toBe(200);
    expect(updates()).toEqual([{ type: "race-plans-updated", gameId: "fm-2023" }]);

    received.length = 0;
    const active = await racePlanRoutes.request("/api/race-plans/active", json("PUT", { gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, planId: plan.id }));
    expect(active.status).toBe(200);
    expect(updates()).toEqual([{ type: "race-plans-updated", gameId: "fm-2023" }]);

    received.length = 0;
    expect((await racePlanRoutes.request(`/api/race-plans/${plan.id}`, { method: "DELETE" })).status).toBe(200);
    plans.splice(plans.indexOf(plan.id), 1);
    expect(updates()).toEqual([{ type: "race-plans-updated", gameId: "fm-2023" }]);

    received.length = 0;
    expect((await racePlanRoutes.request(`/api/race-plans/${plan.id}`, { method: "DELETE" })).status).toBe(404);
    expect(updates()).toEqual([]);
  });
});

describe("audit gaps: active plan fuel reserve", () => {
  const scope = { gameId: "fm-2023", carId: "audit-reserve-car", trackId: "5" } as const;
  async function activePlan(pi: number | null) {
    const plan = await createRacePlan({
      name: "Reserve", gameId: "fm-2023", carId: scope.carId, trackId: scope.trackId, pi, totalLaps: 2, fuelUnit: "tankFraction", notes: "",
      generation: { fuelCapacity: 1, fuelReserve: 0.1, energyReserveFraction: 0 },
      stints: [{ endLap: 2, startFuel: null, compounds: [null, null, null, null], sourceSessionId: null, sourceStintId: null }],
    });
    plans.push(plan.id);
    await setActiveRacePlan({ ...scope, planId: plan.id });
    return plan;
  }

  test("returns the reserve when scope matches, none on Forza PI mismatch", async () => {
    await activePlan(800);
    expect(await getActivePlanFuelReserve({ ...scope, pi: 800 })).toEqual({ fuelReserve: 0.1, fuelUnit: "tankFraction" });
    expect(await getActivePlanFuelReserve({ ...scope, pi: 801 })).toBeNull();
    expect(await getActivePlanFuelReserve({ ...scope, pi: null })).toBeNull();
  });

  test("returns none when the plan's fuel unit is not a supported unit", async () => {
    const plan = await activePlan(null);
    expect(await getActivePlanFuelReserve({ ...scope, pi: null })).toEqual({ fuelReserve: 0.1, fuelUnit: "tankFraction" });
    await client.execute({ sql: "UPDATE race_plans SET payload = json_set(payload, '$.fuelUnit', 'gal') WHERE id = ?", args: [plan.id] });
    expect(await getActivePlanFuelReserve({ ...scope, pi: null })).toBeNull();
  });
});
