import { expect, test } from "bun:test";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAllAcEvoFreeRoamRoutes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { getGeneratedRaceline } from "@raceiq/game-catalogs/racing/tracks/geometry/generated-raceline";
import { trackGeometryRoutes } from "@raceiq/tracks-catalogue/server";
import { racingLineCorridors } from "@raceiq/tooling-data/tracks/racing-line-corridors";
import { initServerGameAdapters } from "../../src/games/init";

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

test("every corridor without a game racing line has a committed line matching its current edges", () => {
  const stale: string[] = [];
  let checked = 0;
  for (const corridor of racingLineCorridors()) {
    if (corridor.hasNativeLine) continue;
    checked++;
    const line = getGeneratedRaceline(corridor.gameId, corridor.key, corridor.leftEdge, corridor.rightEdge);
    if (!line || line.length < corridor.leftEdge.length * 0.95) stale.push(`${corridor.gameId}/${corridor.key}`);
  }
  expect(checked).toBeGreaterThan(200);
  expect(stale, "rerun `bun run tracks:racelines`").toEqual([]);
}, 120_000);

test("AC Evo Time Attack and sprint routes serve a racing line that runs start to finish", async () => {
  const map = AC_EVO_FREE_ROAM_MAPS[0];
  const routes = getAllAcEvoFreeRoamRoutes(map);
  const timeAttack = routes.find((route) => route.id.startsWith("ta_"));
  const sprint = routes.find((route) => route.id.startsWith("sr_"));
  for (const route of [timeAttack!, sprint!]) {
    const response = await trackGeometryRoutes.request(`/api/track-boundaries/${encodeURIComponent(map.id)}?gameId=ac-evo&routeId=${route.id}`);
    const body = await response.json() as { raceLine: Point[] | null };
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

test("tracks without a game racing line serve the generated one in every supported game", async () => {
  const served = new Map<string, boolean>();
  for (const corridor of racingLineCorridors()) {
    if (corridor.hasNativeLine || corridor.key.startsWith("free-roam/") || served.has(corridor.gameId)) continue;
    const response = await trackGeometryRoutes.request(`/api/track-boundaries/${encodeURIComponent(corridor.key)}?gameId=${corridor.gameId}`);
    const body = await response.json() as { raceLine: Point[] | null } | null;
    served.set(corridor.gameId, (body?.raceLine?.length ?? 0) > 10);
  }
  expect(Object.fromEntries(served)).toEqual({ "fm-2023": true, "f1-2025": true, ams2: true });
}, 120_000);
