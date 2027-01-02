import { afterAll, beforeAll, expect, test } from "bun:test";
import { rankLaps } from "../../../contracts/leaderboard";
import { createLeaderboardRoutes } from "../../../server/leaderboards";

const SPA = JSON.stringify(["Spa-Francorchamps", "GP"]);
const board = (boardId: string, carId: string, layoutId = "GP", gameId = "ac-evo") => ({ boardId, gameId, carId, carName: carId, trackId: "Spa-Francorchamps", trackName: "Spa-Francorchamps", layoutId, entries: 2 });
const row = (lapId: string, userId: string, lapTimeMs: number) => ({ lapId, driver: { userId, displayName: userId }, lapTimeMs, acceptedAt: "2026-05-01T00:00:00Z", gameVersion: "0.4.1", assists: null, aids: { ers: null, drs: null }, rank: 1 });
const files: Record<string, unknown> = {
  "/v1/index.json": { boards: [board("aa", "Porsche 992 GT3 R"), board("bb", "Ferrari 488 Challenge Evo"), board("cc", "Porsche 992 GT3 R", "Other"), board("dd", "Porsche 992 GT3 R", "GP", "acc"), board("ee", "BMW M2 CS Racing"), { ...board("f1", "41", "", "f1-2025"), trackId: "32", trackName: "Losail" }] },
  "/v1/boards/aa.json": { rows: [row("a1", "ann", 137_000), row("a2", "bob", 139_000)] },
  "/v1/boards/f1.json": { rows: [
    { ...row("f1", "ann", 86_709), assists: { tc: 2, gearbox: 1, racingLine: 0 }, aids: { ers: true, drs: false } },
    { ...row("f2", "bob", 87_000), assists: null, aids: { ers: null, drs: null } },
  ] },
  "/v1/boards/bb.json": { rows: [row("b1", "bob", 138_000), row("b2", "cid", 141_000)] },
};
let isBroken = false;
let server: ReturnType<typeof Bun.serve>;
let get: (path: string) => Promise<Response>;

beforeAll(() => {
  server = Bun.serve({ port: 0, fetch: (request) => {
    if (isBroken) return new Response(null, { status: 500 });
    const file = files[new URL(request.url).pathname];
    return file ? Response.json(file) : new Response(null, { status: 404 });
  } });
  const routes = createLeaderboardRoutes(server.url.origin);
  get = async (path) => routes.request(path);
});
afterAll(() => server.stop(true));

const lapsPath = `/api/online/leaderboard/laps?gameId=ac-evo&trackId=${encodeURIComponent(SPA)}`;

test("lists each track layout of the game once", async () => {
  const { tracks } = await (await get("/api/online/leaderboard/tracks?gameId=ac-evo")).json() as { tracks: { trackId: string; layout: string; drivers: number }[] };
  expect(tracks.map(({ trackId, drivers }) => ({ trackId, drivers }))).toEqual([{ trackId: SPA, drivers: 6 }, { trackId: JSON.stringify(["Spa-Francorchamps", "Other"]), drivers: 2 }]);
  expect(await (await get("/api/online/leaderboard/tracks?gameId=acc")).json()).toEqual({ tracks: [] });
});

test("merges every car of a layout into one list, one lap per driver, and skips a deleted board", async () => {
  const response = await get(lapsPath);
  expect(response.status).toBe(200);
  const { laps } = await response.json() as { laps: Parameters<typeof rankLaps>[0] };
  const order = (filter: Parameters<typeof rankLaps>[1]) => rankLaps(laps, filter).map(({ rank, lapId }) => `${rank}:${lapId}`);
  expect(order({})).toEqual(["1:a1", "2:b1", "3:b2"]);
  expect(order({ carClass: "GT3" })).toEqual(["1:a1", "2:a2"]);
  expect(order({ carClass: "Cup" })).toEqual(["1:b1", "2:b2"]);
  expect(order({ carId: "Porsche 992 GT3 R" })).toEqual(["1:a1", "2:a2"]);
  expect(order({ carClass: "Road" })).toEqual([]);
});

test("an F1 board shows which aids a lap used, and stays silent about unknown ones", async () => {
  const { laps } = await (await get("/api/online/leaderboard/laps?gameId=f1-2025&trackId=32")).json() as { laps: { lapId: string; aids: string[] }[] };
  expect(laps.map(({ lapId, aids }) => ({ lapId, aids: aids.toSorted() }))).toEqual([{ lapId: "f1", aids: ["ers", "tc"] }, { lapId: "f2", aids: [] }]);
});

test("answers 503 when the leaderboard files cannot be read", async () => {
  isBroken = true;
  expect((await get(lapsPath)).status).toBe(503);
  isBroken = false;
});

test("on equal times the newer game version ranks first, then the earlier lap", () => {
  const car = { id: "car", name: "Car", class: "GT3", imageUrl: null };
  const lap = (lapId: string, gameVersion: string | null, acceptedAt: string) => ({ lapId, driver: { userId: lapId, displayName: lapId }, lapTimeMs: 90_000, acceptedAt, gameVersion, car, aids: [] });
  const laps = [lap("unknown", null, "2026-01-01"), lap("old", "0.9.4", "2026-01-01"), lap("later", "0.10.2", "2026-01-03"), lap("first", "0.10.2", "2026-01-02")];
  expect(rankLaps(laps, {}).map(({ lapId }) => lapId)).toEqual(["first", "later", "old", "unknown"]);
});
