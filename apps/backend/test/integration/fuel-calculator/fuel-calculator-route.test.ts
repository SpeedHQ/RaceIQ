import { afterEach, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import { deleteSession, insertSession } from "@raceiq/backend-core/db/session-queries";
import { insertLap, setLapMetrics } from "@raceiq/backend-core/db/lap-mutation-queries";
import { createFuelCalculatorRoutes } from "../../../src/routes/fuel-calculator-routes";

const gameId: GameId = "acc";
const carId = "91001";
const trackId = "92002";
const sessionIds: number[] = [];
afterEach(async () => {
  for (const id of sessionIds.splice(0)) await deleteSession(id);
});

const live = createFuelCalculatorRoutes(() => ({ gameId, carId, trackId }));
const idle = createFuelCalculatorRoutes(() => null);
const get = (app: typeof live, headers: Record<string, string> = { "X-Game-Id": gameId }) =>
  app.request("http://localhost/api/fuel-calculator", { headers });

async function seed(laps: { fuel: number | null; seconds: number; valid?: boolean; classification?: "pace" | "out_lap" }[]) {
  const sessionId = await insertSession(carId, trackId, gameId);
  sessionIds.push(sessionId);
  for (const [index, lap] of laps.entries()) {
    const id = await insertLap(sessionId, index + 1, lap.seconds, lap.valid ?? true, null, 0, null, null, null, null, lap.classification ?? "pace");
    if (lap.fuel != null) await setLapMetrics(id, lap.fuel, null);
  }
}

test("B1: returns means over valid recorded laps", async () => {
  await seed([
    { fuel: 2.8, seconds: 100 },
    { fuel: 3.0, seconds: 102 },
    { fuel: 2.9, seconds: 104 },
    { fuel: 1.0, seconds: 90, valid: false },
    { fuel: 1.0, seconds: 90, classification: "out_lap" },
  ]);
  const response = await get(live);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    live: true,
    carOrdinal: 91001,
    trackOrdinal: 92002,
    recorded: { fuelPerLap: 2.9, avgLapTimeMs: 102_000, sampleLaps: 3 },
    unit: "L",
  });
});

test("B2: laps more than 25% from the median are excluded", async () => {
  await seed([
    { fuel: 2.8, seconds: 100 },
    { fuel: 3.0, seconds: 100 },
    { fuel: 2.9, seconds: 100 },
    { fuel: 6.0, seconds: 140 },
  ]);
  const body = await (await get(live)).json() as { recorded: { fuelPerLap: number; avgLapTimeMs: number; sampleLaps: number } };
  expect(body.recorded).toEqual({ fuelPerLap: 2.9, avgLapTimeMs: 100_000, sampleLaps: 3 });
});

test("live session without recorded laps reports null recorded", async () => {
  expect(await (await get(live)).json()).toEqual({ live: true, carOrdinal: 91001, trackOrdinal: 92002, recorded: null, unit: null });
});

test("B3: no live session returns the all-null shape; bad game header is 400", async () => {
  expect(await (await get(idle)).json()).toEqual({ live: false, carOrdinal: null, trackOrdinal: null, recorded: null, unit: null });
  expect((await get(idle, {})).status).toBe(400);
  expect((await get(idle, { "X-Game-Id": "nope" })).status).toBe(400);
});

test("live session of another game is not reported", async () => {
  expect(await (await get(live, { "X-Game-Id": "f1-2025" })).json()).toMatchObject({ live: false });
});
