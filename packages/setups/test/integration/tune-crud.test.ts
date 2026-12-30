import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { communityTunes, tunes } from "@raceiq/db/schema";
import { createTuneResourceRoutes } from "../../server/tunes/resource-routes";

const CATALOG_ID = "tune-crud-community";
const routes = createTuneResourceRoutes({ getSetupsBaseDir: async () => null });
const send = (method: string, path: string, body?: unknown) => routes.request(path, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });

const forzaSettings = {
  tires: { frontPressure: 1.9, rearPressure: 1.9 }, gearing: { finalDrive: 3.5 }, alignment: { frontCamber: -1, rearCamber: -0.5, frontToe: 0, rearToe: 0 },
  antiRollBars: { front: 20, rear: 20 }, springs: { frontRate: 100, rearRate: 100, frontHeight: 10, rearHeight: 10 }, damping: { frontRebound: 8, rearRebound: 8, frontBump: 5, rearBump: 5 },
  aero: { frontDownforce: 100, rearDownforce: 100 }, differential: { rearAccel: 60, rearDecel: 30 }, brakes: { balance: 50, pressure: 100 },
};
const accSettings = { basicSetup: { tyres: { tyrePressure: [49, 45, 0, 0] } } };

let before: number[];
const added = async () => (await db.select({ id: tunes.id }).from(tunes).all()).map(({ id }) => id).filter((id) => !before.includes(id));
const listed = async (gameId: string) => {
  const ids = await added();
  return (await (await send("GET", `/api/tunes?gameId=${gameId}`)).json() as { id: number; name: string; source: string }[]).filter(({ id }) => ids.includes(id));
};

beforeEach(async () => { before = (await db.select({ id: tunes.id }).from(tunes).all()).map(({ id }) => id); });
afterEach(async () => {
  const ids = await added();
  if (ids.length) await db.delete(tunes).where(inArray(tunes.id, ids)).run();
  await db.delete(communityTunes).where(eq(communityTunes.id, CATALOG_ID)).run();
});

test.each([["fm-2023", forzaSettings], ["acc", accSettings], ["ac-evo", { "Pressure FL": 28, "Toe R": 0 }]] as const)("%s: a setup keeps its values through create, edit and duplicate, and only the deleted copy goes", async (gameId, settings) => {
  const created = await send("POST", "/api/tunes", { gameId, name: "Circuit", author: "Me", carId: "2860", category: "circuit", settings });
  expect(created.status).toBe(201);
  const { id } = await created.json() as { id: number };
  expect((await send("PUT", `/api/tunes/${id}`, { name: "Edited" })).status).toBe(200);
  expect(await (await send("GET", `/api/tunes/${id}`)).json()).toMatchObject({ gameId, name: "Edited", author: "Me", carId: "2860", source: "user", settings });

  const copy = await (await send("POST", `/api/tunes/${id}/duplicate`)).json() as { id: number };
  expect(copy).toMatchObject({ gameId, name: "Edited (copy)", carId: "2860", settings });
  expect((await listed(gameId)).map(({ name }) => name).sort()).toEqual(["Edited", "Edited (copy)"]);
  expect((await send("DELETE", `/api/tunes/${copy.id}`)).status).toBe(200);
  expect((await listed(gameId)).map(({ name }) => name)).toEqual(["Edited"]);
});

test("a community setup is cloned into your own list and stays in the catalogue", async () => {
  await db.insert(communityTunes).values({ id: CATALOG_ID, gameId: "fm-2023", carId: "2860", name: "Road America Circuit", author: "Guide", category: "circuit", settings: JSON.stringify(forzaSettings) }).run();
  const clone = await send("POST", `/api/tunes/clone/${CATALOG_ID}`);
  expect(clone.status).toBe(201);
  expect(await clone.json()).toMatchObject({ gameId: "fm-2023", name: "Road America Circuit (copy)", author: "Guide", source: "catalog-clone", catalogId: CATALOG_ID, settings: forzaSettings });
  expect((await listed("fm-2023")).map(({ source }) => source)).toEqual(["catalog-clone"]);
  expect(await db.select({ id: communityTunes.id }).from(communityTunes).where(eq(communityTunes.id, CATALOG_ID)).get()).toBeDefined();
  expect((await send("POST", "/api/tunes/clone/unknown")).status).toBe(404);
});

test("a setup without a name or with incomplete Forza settings is refused", async () => {
  const body = { gameId: "fm-2023", name: "Circuit", author: "Me", carId: "2860", category: "circuit", settings: forzaSettings };
  const { brakes: _brakes, ...incomplete } = forzaSettings;
  for (const refused of [{ ...body, name: "" }, { ...body, settings: incomplete }]) expect((await send("POST", "/api/tunes", refused)).status).toBe(400);
  expect(await added()).toEqual([]);
});
