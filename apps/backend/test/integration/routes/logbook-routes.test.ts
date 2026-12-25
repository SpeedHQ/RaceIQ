import { afterEach, describe, expect, test } from "bun:test";
import { inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions, timeAttackRuns } from "@raceiq/db/schema";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LogbookResponse } from "@raceiq/shared/racing/laps/logbook";
import { initServerGameAdapters } from "../../../src/games/init";
import app from "../../../src/routes/index";

initServerGameAdapters();

const seededSessions: number[] = [];

async function seedSession(values: Partial<typeof sessions.$inferInsert> = {}): Promise<number> {
  const row = await db.insert(sessions)
    .values({ gameId: "fm-2023", trackId: "530", carId: "3305", ...values })
    .returning({ id: sessions.id }).get();
  seededSessions.push(row.id);
  return row.id;
}

async function seedLap(sessionId: number, lapNumber: number, lapTime: number, isValid = true): Promise<number> {
  const row = await db.insert(laps).values({ sessionId, lapNumber, lapTime, isValid }).returning({ id: laps.id }).get();
  return row.id;
}

/** Other suites share this process's database, so only visits seeded here are compared. */
async function seededVisits(gameId: GameId): Promise<LogbookResponse["visits"]> {
  const response = await app.request("/api/logbook", { headers: { "X-Game-Id": gameId } });
  expect(response.status).toBe(200);
  const body = await response.json() as LogbookResponse;
  return body.visits.filter((visit) => seededSessions.includes(visit.sessionId));
}

afterEach(async () => {
  if (seededSessions.length === 0) return;
  const lapIds = (await db.select({ id: laps.id }).from(laps).where(inArray(laps.sessionId, seededSessions)).all()).map((lap) => lap.id);
  if (lapIds.length > 0) await db.delete(timeAttackRuns).where(inArray(timeAttackRuns.lapId, lapIds)).run();
  await db.delete(laps).where(inArray(laps.sessionId, seededSessions)).run();
  await db.delete(sessions).where(inArray(sessions.id, seededSessions)).run();
  seededSessions.length = 0;
});

describe("GET /api/logbook", () => {
  test("B1: returns visits newest first with laps in lap order and UTC timestamps", async () => {
    const isoStored = await seedSession({ createdAt: "2026-03-01T09:00:00.000Z" });
    const newest = await seedSession({ createdAt: "2026-03-01 10:00:00", carId: "2267" });
    const newestTie = await seedSession({ createdAt: "2026-03-01 10:00:00", trackId: "78" });
    const isoLap = await seedLap(isoStored, 1, 150.25);
    const second = await seedLap(newest, 2, 141.5, false);
    const first = await seedLap(newest, 1, 142.125);
    const invalidOnly = await seedLap(newestTie, 1, 99.5, false);

    expect(await seededVisits("fm-2023")).toEqual([
      { sessionId: newestTie, trackId: "78", carId: "3305", createdAt: "2026-03-01T10:00:00.000Z", laps: [{ id: invalidOnly, time: 99.5, valid: false }] },
      {
        sessionId: newest, trackId: "530", carId: "2267", createdAt: "2026-03-01T10:00:00.000Z",
        laps: [{ id: first, time: 142.125, valid: true }, { id: second, time: 141.5, valid: false }],
      },
      { sessionId: isoStored, trackId: "530", carId: "3305", createdAt: "2026-03-01T09:00:00.000Z", laps: [{ id: isoLap, time: 150.25, valid: true }] },
    ]);
  });

  test("B2: omits rival, empty, unidentified and time attack driving, and other games", async () => {
    const mixed = await seedSession({ gameId: "ac-evo", trackId: "track", carId: "car" });
    const circuitLap = await seedLap(mixed, 1, 120);
    const runBesideCircuit = await seedLap(mixed, 2, 90);
    await seedLap(mixed, 3, 0);

    const runOnly = await seedSession({ gameId: "ac-evo", trackId: "track", carId: "car" });
    const run = await seedLap(runOnly, 1, 80);
    for (const lapId of [runBesideCircuit, run]) {
      await db.insert(timeAttackRuns).values({ lapId, map: "eifel", routeId: "ta_verborgene_strecke", splitsMs: "[]" }).run();
    }

    await seedLap(await seedSession({ gameId: "ac-evo", trackId: "track", carId: "car", ownership: "others" }), 1, 100);
    await seedLap(await seedSession({ gameId: "ac-evo", trackId: "", carId: "car" }), 1, 100);
    await seedLap(await seedSession({ gameId: "ac-evo", trackId: "track", carId: "" }), 1, 100);
    await seedSession({ gameId: "ac-evo", trackId: "track", carId: "car" });
    const otherGame = await seedSession();
    await seedLap(otherGame, 1, 100);

    const visits = await seededVisits("ac-evo");
    expect(visits.map(({ sessionId, laps: visitLaps }) => ({ sessionId, laps: visitLaps }))).toEqual([
      { sessionId: mixed, laps: [{ id: circuitLap, time: 120, valid: true }] },
    ]);
    expect((await seededVisits("fm-2023")).map((visit) => visit.sessionId)).toEqual([otherGame]);
  });

  test("B3: rejects a missing or invalid game", async () => {
    for (const headers of [undefined, { "X-Game-Id": "unsupported" }]) {
      const response = await app.request("/api/logbook", { headers });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: expect.any(String) });
    }
  });
});

describe("GET /api/tracks cornerCount", () => {
  test("B4: counts mapped Forza corners individually and reports unmapped layouts as null", async () => {
    const tracks = await (await app.request("/api/tracks?gameId=fm-2023")).json() as { id: string; cornerCount: number | null }[];
    expect(tracks.find((track) => track.id === "530")?.cornerCount).toBe(19);
    expect(tracks.find((track) => track.id === "78")?.cornerCount).toBeNull();
  });

  test.each(["f1-2025", "acc", "ac-evo", "lmu", "ams2", "iracing"])("B4: every %s track has a positive count or null", async (gameId) => {
    const tracks = await (await app.request(`/api/tracks?gameId=${gameId}`)).json() as { id: string; cornerCount: number | null }[];
    expect(tracks.length).toBeGreaterThan(0);
    expect(tracks.filter(({ cornerCount }) => cornerCount !== null && !(cornerCount > 0))).toEqual([]);
  });
});

test("Forza cars expose the year, make and model that form their name", async () => {
  const cars = await (await app.request("/api/cars", { headers: { "X-Game-Id": "fm-2023" } })).json() as { name: string; year: number; make: string; model: string }[];
  expect(cars.length).toBeGreaterThan(0);
  expect(cars.filter((car) => car.name !== `${car.year} ${car.make} ${car.model}`)).toEqual([]);
});
