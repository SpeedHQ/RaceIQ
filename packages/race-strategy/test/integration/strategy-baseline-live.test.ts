import { expect, test } from "bun:test";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { BaselineResponseSchema, PitEstimatePageSchema, StintsResponseSchema } from "@raceiq/race-strategy-core/contracts/strategy-schemas";
import { ingestNativeRun, type NativeLap, type NativeRun } from "../e2e/native-source";
import type { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { apiRequest, withStrategyServer } from "../support/server";

const headers = { "X-Game-Id": "fm-2023" };
const laps: NativeLap[] = Array.from({ length: 3 }, () => ({ fuelUsed: 0.03, wear: [0.006, 0.009, 0.012, 0.015] }));
const sessions = z.array(z.object({ id: z.number().int(), carId: z.string(), trackId: z.string() }));
const statusSchema = z.object({ currentSession: z.object({ id: z.number().int(), carId: z.number().or(z.string()), trackId: z.string() }).nullable() });
const wsEnvelope = z.object({ type: z.string(), gameId: z.string().optional(), driverKey: z.string().optional(), historyRevision: z.number().optional(), context: z.object({ pit: z.object({ strategy: z.object({ sessionId: z.number(), revision: z.number(), historyRevision: z.number(), fuel: z.object({ value: z.number().nullable(), source: z.string().nullable(), eligibleLaps: z.number() }), tires: z.array(z.object({ value: z.number().nullable(), source: z.string().nullable(), eligibleLaps: z.number() })) }).nullable().optional() }).nullable().optional() }).optional() });

async function listSessions(apiURL: string) {
  const response = await apiRequest(apiURL, "/api/sessions?gameId=fm-2023");
  expect(response.ok, response.text).toBe(true);
  return sessions.parse(JSON.parse(response.text));
}
async function stints(apiURL: string, id: number) {
  const response = await apiRequest(apiURL, `/api/sessions/${id}/stints`, { headers });
  expect(response.ok, response.text).toBe(true);
  return StintsResponseSchema.parse(JSON.parse(response.text)).stints;
}
async function baseline(apiURL: string, id: number, stintId: string) {
  const response = await apiRequest(apiURL, `/api/sessions/${id}/strategy-baseline?stintId=${encodeURIComponent(stintId)}`, { headers });
  expect(response.ok, response.text).toBe(true);
  return BaselineResponseSchema.parse(JSON.parse(response.text)).baseline;
}
async function estimates(apiURL: string, id: number) {
  const response = await apiRequest(apiURL, `/api/sessions/${id}/pit-estimates`, { headers });
  expect(response.ok, response.text).toBe(true);
  return PitEstimatePageSchema.parse(JSON.parse(response.text)).estimates;
}
async function pulse(runtime: IsolatedServer, carId: number, timestampMs: number, source: Pick<NativeRun, "firstLap" | "initialFuel" | "initialWear"> = {}) {
  await ingestNativeRun({ carId, timestampMs, laps: [], ...source }, runtime.udpPort);
}
async function sessionFromStatus(apiURL: string) {
  const response = await apiRequest(apiURL, "/api/status");
  expect(response.ok, response.text).toBe(true);
  const session = statusSchema.parse(JSON.parse(response.text)).currentSession;
  expect(session).not.toBeNull();
  return session!;
}

async function eventually<T>(read: () => T | Promise<T>, check: (value: T) => void): Promise<void> {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const value = await read();
    try {
      check(value);
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
    await delay(100);
  }
}

// E3/E4/E7: real native ingestion, strategy APIs and post-commit namespace notifications.
test("active baseline invalidates and restores across source rebuild, correction, and deletion", () => withStrategyServer(async (runtime) => {
  const { apiURL } = runtime;
  const socket = new WebSocket(`${apiURL.replace("http:", "ws:")}/ws`);
  const historyEvents: Array<{ gameId?: string; driverKey?: string; historyRevision?: number }> = [];
  const targetSnapshots: Array<{ sessionId: number; historyRevision: number; fuel: { value: number | null; source: string | null; eligibleLaps: number }; tires: Array<{ value: number | null; source: string | null; eligibleLaps: number }> }> = [];
  let targetId = -1;
  socket.addEventListener("message", (event) => {
    if (typeof event.data !== "string") return;
    let raw: unknown;
    try { raw = JSON.parse(event.data); } catch { return; }
    const message = wsEnvelope.safeParse(raw);
    if (!message.success) return;
    if (message.data.type === "strategy-history-updated") historyEvents.push(message.data);
    const strategy = message.data.context?.pit?.strategy;
    if (strategy?.sessionId === targetId) targetSnapshots.push(strategy);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("Production WebSocket connection failed")), { once: true });
    });
    // A has three complete valid laps. Close it by transitioning to another car.
    await ingestNativeRun({ carId: 642, timestampMs: 10_000, laps }, runtime.udpPort);
    const a = await sessionFromStatus(apiURL);
    expect(String(a.carId)).toBe("642");
    await eventually(async () => (await stints(apiURL, a.id)).reduce((sum, row) => sum + row.completedLaps, 0), (value) => expect(value).toBe(3));
    const aFuelSamples = (await stints(apiURL, a.id)).reduce((sum, row) => sum + row.fuel.eligibleLaps, 0);
    await pulse(runtime, 639, 200_000);
    await eventually(async () => String((await sessionFromStatus(apiURL)).carId), (value) => expect(value).toBe("639"));
    await pulse(runtime, 642, 210_000);
    await eventually(async () => String((await sessionFromStatus(apiURL)).carId), (value) => expect(value).toBe("642"));
    const b = await sessionFromStatus(apiURL);
    expect(b.id).not.toBe(a.id);
    targetId = b.id;
    await eventually(async () => (await stints(apiURL, b.id)).length > 0, (value) => expect(value).toBe(true));
    const bStint = (await stints(apiURL, b.id)).at(-1)!;
    expect(bStint.completedLaps).toBe(0);
    expect(bStint.fuel.value).toBeNull(); // summaries are measured populations, not fallback rates

    await eventually(async () => (await baseline(apiURL, b.id, bStint.id)).fuel.source, (value) => expect(value).toBe("history"));
    const prior = await baseline(apiURL, b.id, bStint.id);
    expect(prior.fuel.value).toBeCloseTo(0.03, 5);
    expect(prior.fuel.eligibleLaps).toBe(aFuelSamples);
    expect(aFuelSamples).toBeGreaterThan(0);
    expect(prior.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ metric: "fuel", sessionId: a.id, eligibleLaps: aFuelSamples })]));
    for (let index = 1; index <= 12; index++) await pulse(runtime, 642, 210_000 + index * 250);
    await eventually(() => targetSnapshots.some((snapshot) => snapshot.fuel.source === "history" && snapshot.tires.every((tire) => tire.source !== "history")), (value) => expect(value).toBe(true));
    const initialHistoryRevision = prior.historyRevision;
    const aSaved = await estimates(apiURL, a.id);
    const bSaved = await estimates(apiURL, b.id);
    const originalBIds = new Set(bSaved.map((record) => record.id));

    // Actual reprocess route rebuilds derived evidence; cross-session summary revision need not change.
    const rebuildRevision = prior.historyRevision;
    const rebuild = await apiRequest(apiURL, `/api/sessions/${a.id}/reprocess`, { method: "POST", timeoutMs: 60_000 });
    expect(rebuild.ok, rebuild.text).toBe(true);
    await eventually(async () => (await baseline(apiURL, b.id, bStint.id)).historyRevision, (value) => expect(value).toBeGreaterThan(rebuildRevision));
    expect(await estimates(apiURL, a.id)).toEqual(aSaved);
    expect((await estimates(apiURL, b.id)).filter((record) => originalBIds.has(record.id))).toEqual(bSaved);

    // Correct A away from car 642. Replay live heartbeats with monotonic sub-5s gaps; old evidence must not return.
    const patch = async (carId: string) => {
      const response = await apiRequest(apiURL, `/api/sessions/${a.id}/identity`, { method: "PATCH", headers, json: { gameId: "fm-2023", carId, trackId: a.trackId } });
      expect(response.ok, response.text).toBe(true);
    };
    await patch("639");
    await eventually(async () => (await baseline(apiURL, b.id, bStint.id)).fuel.value, (value) => expect(value).toBeNull());
    const correctedRevision = (await baseline(apiURL, b.id, bStint.id)).historyRevision;
    let timestamp = 213_000;
    for (let index = 0; index < 8; index++) { timestamp += 250; await pulse(runtime, 642, timestamp); }
    const corrected = await baseline(apiURL, b.id, bStint.id);
    expect(corrected.historyRevision).toBeGreaterThanOrEqual(correctedRevision);
    expect(corrected.fuel.value).toBeNull();
    expect(corrected.evidence.some((row) => row.sessionId === a.id)).toBe(false);
    expect(await estimates(apiURL, a.id)).toEqual([]);

    // Restore source via identity correction + actual reprocessing; then prove current fuel independently takes over.
    await patch("642");
    const restored = await apiRequest(apiURL, `/api/sessions/${a.id}/reprocess`, { method: "POST", timeoutMs: 60_000 });
    expect(restored.ok, restored.text).toBe(true);
    await eventually(async () => (await baseline(apiURL, b.id, bStint.id)).fuel.source, (value) => expect(value).toBe("history"));
    const restoredBaseline = await baseline(apiURL, b.id, bStint.id);
    const beforeDeleteRevision = restoredBaseline.historyRevision;
    // The first completed interval crosses a deliberate source gap; only the next two qualify.
    let currentTimestamp = timestamp + 6_000;
    for (let index = 0; index < 3; index++) {
      const next = currentTimestamp + 1_000;
      const wear = 0.1 + index * 0.001;
      await ingestNativeRun({ carId: 642, timestampMs: next, firstLap: index + 1, initialFuel: 0.9 - index * 0.02, initialWear: [wear, wear, wear, wear], laps: [{ fuelUsed: 0.02, wear: [0.001, 0.001, 0.001, 0.001] }] }, runtime.udpPort);
      currentTimestamp = next + 60_250;
    }
    await eventually(async () => (await stints(apiURL, b.id)).at(-1)?.fuel.eligibleLaps, (value) => expect(value).toBe(2));
    const currentRate = (await stints(apiURL, b.id)).at(-1)!.fuel;
    expect(currentRate.source).toBe("current-stint");
    expect(currentRate.value).toBeCloseTo(0.02, 5);

    // Delete A via actual bulk-delete route while B remains live; history disappears, current B rate remains.
    const deletion = await apiRequest(apiURL, "/api/sessions/bulk-delete", { method: "POST", json: { ids: [a.id] } });
    expect(deletion.ok, deletion.text).toBe(true);
    await eventually(async () => (await listSessions(apiURL)).some((session) => session.id === a.id), (value) => expect(value).toBe(false));
    await eventually(async () => (await baseline(apiURL, b.id, bStint.id)).historyRevision, (value) => expect(value).toBeGreaterThan(beforeDeleteRevision));
    const afterDelete = await baseline(apiURL, b.id, bStint.id);
    expect(afterDelete.fuel.value).toBeNull();
    expect(afterDelete.evidence.some((row) => row.sessionId === a.id)).toBe(false);
    for (let index = 1; index <= 12; index++) await pulse(runtime, 642, currentTimestamp + index * 250, { firstLap: 4, initialFuel: 0.84, initialWear: [0.103, 0.103, 0.103, 0.103] });
    await eventually(() => targetSnapshots.some((snapshot) => snapshot.historyRevision > beforeDeleteRevision && snapshot.fuel.source === "current-stint" && Math.abs((snapshot.fuel.value ?? 0) - 0.02) < 0.00001), (value) => expect(value).toBe(true));
    const finalRate = (await stints(apiURL, b.id)).at(-1)!.fuel;
    expect(finalRate.source).toBe("current-stint");
    expect(finalRate.value).toBeCloseTo(0.02, 5);
    expect((await estimates(apiURL, b.id)).filter((record) => originalBIds.has(record.id))).toEqual(bSaved);
    expect(historyEvents.some((event) => event.driverKey === "local-player" && (event.historyRevision ?? 0) > initialHistoryRevision)).toBe(true);
    expect(targetSnapshots.some((snapshot) => snapshot.historyRevision > initialHistoryRevision && snapshot.fuel.source !== "history")).toBe(true);
  } finally {
    socket.close();
  }
}), 240_000);
