import { afterEach, expect, spyOn, test } from "bun:test";
import * as lapReads from "@raceiq/backend-core/db/lap-read-queries";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { STATIC_LAP_ANALYSIS_VERSION } from "@raceiq/backend-core/lap-analysis/insights";
import { processDashboardSession } from "@raceiq/backend-core/session-capture/dashboard-processor";
import { client, db, readClient } from "@raceiq/db";
import { lapMetrics, laps, sessionResults, sessions } from "@raceiq/db/schema";
import { and, eq } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import type { DriverProfileOverview } from "@raceiq/shared/racing/driver-profile/overview";
import { initServerGameAdapters } from "../../../src/games/init";
import { driverRoutes } from "../../../src/routes/driver-routes";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";

const ids: number[] = [];
afterEach(async () => {
  for (const id of ids.splice(0)) await deleteSession(id);
});

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

async function seedSession(gameId: GameId, days: number, sessionType = "practice") {
  const row = await db.insert(sessions).values({ gameId, carId: "7", trackId: "8", sessionType, ownership: "mine", createdAt: daysAgo(days) })
    .returning({ id: sessions.id }).get();
  ids.push(row.id);
  return row.id;
}

async function seedLaps(sessionId: number, days: number, count: number, coasting = 0) {
  for (let index = 0; index < count; index++) {
    const lap = await db.insert(laps).values({ sessionId, lapNumber: index + 1, lapTime: 90, isValid: true, createdAt: daysAgo(days) })
      .returning({ id: laps.id }).get();
    const insights = index < coasting ? [{ id: "driving-coasting", category: "driving", severity: "info", label: "Coasting", detail: "" }] : [];
    await db.insert(lapMetrics).values({
      lapId: lap.id, insightVersion: STATIC_LAP_ANALYSIS_VERSION, insights: JSON.stringify(insights), unavailableDetectors: "[]", segmentStats: "[]",
    }).run();
  }
}

async function overview(gameId: GameId): Promise<DriverProfileOverview> {
  const response = await driverRoutes.request("/api/drivers/profile/overview", { headers: { "X-Game-Id": gameId } });
  expect(response.status).toBe(200);
  return await response.json() as DriverProfileOverview;
}

test("overview rejects a missing or unknown game", async () => {
  for (const headers of [{}, { "X-Game-Id": "nope" }] as Record<string, string>[]) {
    const response = await driverRoutes.request("/api/drivers/profile/overview", { headers });
    expect(response.status).toBe(400);
    expect(await response.json()).toHaveProperty("error");
  }
});

test("overview reports selected-game career, windowed traits and faults from cached data only", async () => {
  initServerGameAdapters();
  const before = await overview("ams2");
  const current = await seedSession("ams2", 5);
  await seedLaps(current, 5, 12, 6);
  const previous = await seedSession("ams2", 120);
  await seedLaps(previous, 120, 10);
  const old = await seedSession("ams2", 400);
  await seedLaps(old, 400, 2);
  for (const id of [current, previous, old]) {
    await attributeSessionToSelf(id);
    await processDashboardSession(id);
  }
  await seedSession("ams2", 1);
  await seedLaps(await seedSession("iracing", 5), 5, 3);
  const uncached = await db.insert(laps).values({ sessionId: current, lapNumber: 99, lapTime: 91, isValid: true, createdAt: daysAgo(5) })
    .returning({ id: laps.id }).get();
  await attributeSessionToSelf(current);

  const forbidden = () => { throw new Error("overview must not read telemetry or call a model"); };
  const spies = [spyOn(lapReads, "getLapById"), spyOn(lapReads, "getLapsByIds"), spyOn(globalThis, "fetch")];
  for (const spy of spies) spy.mockImplementation(forbidden as never);
  try {
    const body = await overview("ams2");
    expect(body.career.laps - before.career.laps).toBe(24);
    expect(body.career.sessions - before.career.sessions).toBe(3);
    expect(body.career.pendingSessions - before.career.pendingSessions).toBeGreaterThanOrEqual(1);
    expect(body.coverage).toEqual({ eligibleLaps: 23, analysedLaps: 22, currentAnalysedLaps: 12 });
    expect(body.traits.map((trait) => trait.id)).toEqual(["braking", "trail-braking", "throttle", "consistency", "tyre-management", "racecraft"]);
    expect(body.traits[0]).toMatchObject({ current: { score: 83, samples: 12 }, previous: { score: 100, samples: 10 }, delta: -17 });
    expect(body.traits[5]).toMatchObject({ current: { score: null }, unavailableReason: "unsupported-by-game" });
    expect(body.faults).toEqual([{ id: "driving-coasting", trait: "braking", lapsAffected: 6, lapsChecked: 12, medianTimeLossS: null }]);
    expect(body.traits[0]!.weeks.at(-1)).toEqual({ from: body.pace.weeks.at(-1)!.from, score: 83, samples: 12 });
    const coastingLaps = await db.select({ id: laps.id }).from(laps).where(and(eq(laps.sessionId, current), eq(laps.lapNumber, 6))).all();
    expect(body.traits[0]!.findings).toEqual([{
      id: "driving-coasting", affectsScore: true, judged: true, kind: "count", unit: "laps",
      current: { affected: 6, checked: 12 }, previous: { affected: 0, checked: 10 },
      medianTimeLossS: null, stint: null, example: { sessionId: current, lapId: coastingLaps[0]!.id },
    }]);
    expect(body.traits[5]).toMatchObject({ samplesNeeded: null, findings: [] });
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  expect((await db.select().from(lapMetrics).all()).some((row) => row.lapId === uncached.id)).toBe(false);
});

test("racecraft comes from F1 25 race results only", async () => {
  initServerGameAdapters();
  const sessionByPosition = new Map<number, number>();
  for (const [finishingPosition, sessionType] of [[1, "race"], [3, "race"], [4, "race"], [2, "race"], [9, "race"], [20, "qualifying"]] as const) {
    const sessionId = await seedSession("f1-2025", 3, sessionType);
    sessionByPosition.set(finishingPosition, sessionId);
    await db.insert(sessionResults).values({ sessionId, sessionType, finishingPosition, qualifyingPosition: 3 }).run();
  }
  const racecraft = (await overview("f1-2025")).traits[5]!;
  expect(racecraft.current).toEqual({ score: 60, samples: 5 });
  expect(racecraft.findings).toMatchObject([
    { id: "score-racecraft", unit: "races", current: { affected: 2, checked: 5 }, example: { sessionId: sessionByPosition.get(9), lapId: null } },
  ]);
});

test("the number of database reads grows only with batches of 500 laps", async () => {
  initServerGameAdapters();
  const sessionId = await seedSession("ams2", 5);
  const addLaps = async (from: number, to: number) => {
    for (let start = from; start < to; start += 500) {
      const rows = await db.insert(laps).values(Array.from({ length: Math.min(500, to - start) }, (_, index) => ({
        sessionId, lapNumber: start + index + 1, lapTime: 90, isValid: true, createdAt: daysAgo(5),
      }))).returning({ id: laps.id }).all();
      await db.insert(lapMetrics).values(rows.map(({ id }) => ({
        lapId: id, insightVersion: STATIC_LAP_ANALYSIS_VERSION, insights: "[]", unavailableDetectors: "[]", segmentStats: "[]",
      }))).run();
    }
  };
  const readsFor = async (analysedLaps: number) => {
    const spies = [...new Set([client, readClient])].map((connection) => spyOn(connection, "execute"));
    try {
      expect((await overview("ams2")).coverage.analysedLaps).toBe(analysedLaps);
      return spies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  };
  await addLaps(0, 50);
  const small = await readsFor(50);
  await addLaps(50, 5_000);
  expect(small).toBeGreaterThan(0);
  expect(await readsFor(5_000)).toBe(small + 9);
});
