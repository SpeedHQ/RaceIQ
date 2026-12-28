import { expect, test } from "bun:test";
import { AC_EVO_FREE_ROAM_MAPS, getAcEvoLegacyOrdinalTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { getAllAcEvoFreeRoamRoutes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { ams2LayoutRacelineKey, getGeneratedRaceline } from "@raceiq/game-catalogs/racing/tracks/geometry/generated-raceline";
import { trackGeometryRoutes } from "@raceiq/tracks-catalogue/server";
import { racingLineCorridors } from "@raceiq/tooling-data/tracks/racing-line-corridors";
import { minimumCurvatureLine } from "@raceiq/shared/racing/tracks/racing-line";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();

type Point = { x: number; z: number };

function distanceToPolyline(point: Point, polyline: Point[]): number {
  let best = Infinity;
  for (let i = 1; i < polyline.length; i++) {
    const a = polyline[i - 1], b = polyline[i];
    const vx = b.x - a.x, vz = b.z - a.z;
    const lengthSquared = vx * vx + vz * vz;
    const t = lengthSquared > 0 ? Math.min(1, Math.max(0, ((point.x - a.x) * vx + (point.z - a.z) * vz) / lengthSquared)) : 0;
    best = Math.min(best, Math.hypot(point.x - a.x - t * vx, point.z - a.z - t * vz));
  }
  return best;
}

function maxDeviation(stored: Point[], solved: Point[]): number {
  if (stored.length !== solved.length) return Infinity;
  let worst = 0;
  for (let i = 0; i < stored.length; i++) worst = Math.max(worst, Math.hypot(stored[i].x - solved[i].x, stored[i].z - solved[i].z));
  return worst;
}

test("every corridor has a stored line in its SVG, and each game's first corridor matches a fresh solve of its current edges", () => {
  const stale: string[] = [];
  let checked = 0;
  // Tracks discovered at runtime (e.g. by MoTeC imports in the same process) are not bundled and have no committed line.
  const bundledAcEvoIds = new Set([...getAcEvoLegacyOrdinalTracks().values()].map((track) => acEvoTrackId(track.name, track.variant)));
  const sampledGames = new Set<string>();
  for (const corridor of racingLineCorridors()) {
    if (corridor.gameId === "ac-evo" && corridor.trackId !== null && !bundledAcEvoIds.has(corridor.trackId)) continue;
    checked++;
    const line = corridor.source ? getGeneratedRaceline(corridor.gameId, corridor.key) : null;
    if (!line || line.length < 50) {
      stale.push(`${corridor.gameId}/${corridor.key}`);
      continue;
    }
    if (sampledGames.has(corridor.gameId)) continue;
    sampledGames.add(corridor.gameId);
    const solved = minimumCurvatureLine(corridor.leftEdge, corridor.rightEdge, { margin: 1.2, closed: corridor.closed }).points;
    // The reweighted solve amplifies last-bit CPU differences to ~1 cm (a 1e-12 m edge nudge moves Monza by 1.1 cm); a real edge change moves the line by metres.
    if (maxDeviation(line, solved) > 0.1) stale.push(`${corridor.gameId}/${corridor.key}`);
  }
  expect(sampledGames.size).toBe(6);
  expect(checked).toBeGreaterThan(400);
  expect(stale, "rerun `bun run tracks:racelines`").toEqual([]);
}, 120_000);

test("AC Evo Time Attack and sprint routes serve a racing line that runs start to finish", async () => {
  const map = AC_EVO_FREE_ROAM_MAPS[0];
  const routes = getAllAcEvoFreeRoamRoutes(map);
  const timeAttack = routes.find((route) => route.id.startsWith("ta_"));
  const sprint = routes.find((route) => route.id.startsWith("sr_"));
  for (const route of [timeAttack!, sprint!]) {
    const response = await trackGeometryRoutes.request(`/api/track-boundaries/${encodeURIComponent(map.id)}?gameId=ac-evo&routeId=${route.id}`);
    const body = await response.json() as { raceLine: Point[] | null; raceLineSource: string | null };
    expect(body.raceLineSource, route.id).toBe("generated");
    expect(body.raceLine, route.id).not.toBeNull();
    const line = body.raceLine!;
    const middle = (i: number) => ({ x: (route.leftEdge[i].x + route.rightEdge[i].x) / 2, z: (route.leftEdge[i].z + route.rightEdge[i].z) / 2 });
    expect(distanceToPolyline(middle(0), line), `${route.id} start`).toBeLessThan(2);
    expect(distanceToPolyline(middle(route.leftEdge.length - 1), line), `${route.id} finish`).toBeLessThan(2);
    const width = (i: number) => Math.hypot(route.leftEdge[i].x - route.rightEdge[i].x, route.leftEdge[i].z - route.rightEdge[i].z);
    const offRoad = line.filter((point) => distanceToPolyline(point, route.path) > Math.max(...route.path.map((_, i) => width(i))) / 2 + 0.5);
    expect(offRoad.length, `${route.id} points beyond the road`).toBe(0);
  }
});

type Served = { raceLine: Point[] | null; generatedRaceLine: Point[] | null; raceLineSource: string | null } | null;

async function servedByGame(native: boolean): Promise<Map<string, Served>> {
  const served = new Map<string, Served>();
  for (const corridor of racingLineCorridors()) {
    if (corridor.hasNativeLine !== native || corridor.trackId === null || served.has(corridor.gameId)) continue;
    const response = await trackGeometryRoutes.request(`/api/track-boundaries/${encodeURIComponent(corridor.trackId)}?gameId=${corridor.gameId}`);
    served.set(corridor.gameId, await response.json() as Served);
  }
  return served;
}

test("tracks without a game racing line serve the generated one in every supported game", async () => {
  const served = await servedByGame(false);
  const verdict = new Map<string, boolean>();
  for (const [gameId, body] of served) {
    verdict.set(gameId, body?.raceLineSource === "generated" && (body.raceLine?.length ?? 0) > 10 && JSON.stringify(body.generatedRaceLine) === JSON.stringify(body.raceLine));
  }
  expect(Object.fromEntries(verdict)).toEqual({ "fm-2023": true, "f1-2025": true, ams2: true });
}, 120_000);

test("tracks with a game racing line serve it and also offer the generated one", async () => {
  const served = await servedByGame(true);
  const verdict = new Map<string, boolean>();
  for (const [gameId, body] of served) verdict.set(gameId, servesGameAndGenerated(body));
  expect(Object.fromEntries(verdict)).toEqual({ acc: true, "ac-evo": true, lmu: true });
}, 120_000);

function servesGameAndGenerated(body: Served): boolean {
  if (body?.raceLineSource !== "game") return false;
  if ((body.raceLine?.length ?? 0) === 0 || (body.generatedRaceLine?.length ?? 0) <= 10) return false;
  return JSON.stringify(body.generatedRaceLine) !== JSON.stringify(body.raceLine);
}

test("AMS2 layouts missing from the catalogue geometry still have a committed line", () => {
  expect(getGeneratedRaceline("ams2", ams2LayoutRacelineKey("Buenos_Aires_12"))!.length).toBeGreaterThanOrEqual(50);
});
