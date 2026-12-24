import { Hono } from "hono";
import { getLapSummariesByTrack } from "@raceiq/backend-core/db/lap-read-queries";
import { getTimeAttackRuns } from "@raceiq/db/time-attack-queries";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAcEvoFreeRoamRoutes, runSectorTimes, timeAttackRouteFacts } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import type { FreeRoamRouteKind } from "@raceiq/game-ac-evo-metadata/racing/free-roam/types";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import type { TimeAttackRouteResponse, TimeAttackRoutesResponse } from "../contracts/time-attack";
import { toTrackLap } from "./track-laps";

const UNKNOWN = { error: "Unknown free-roam route" } as const;
// Path points are about 5 m apart; every 4th keeps a card outline faithful at a quarter of the size.
const OUTLINE_STEP = 4;

const carName = (carId: string) => tryGetServerGame("ac-evo")?.getCarName(carId) ?? resolveCarName(carId, "ac-evo");

const KINDS: readonly string[] = ["time-attack", "sprint-race"] satisfies FreeRoamRouteKind[];
const isKind = (kind: string): kind is FreeRoamRouteKind => KINDS.includes(kind);

/** AC EVO free-roam Time Attack and sprint race routes with their history; see docs/plans/ac-evo-time-attack-contract.md. */
export const timeAttackRoutes = new Hono()
  .get("/api/ac-evo/free-roam/:map/routes/:kind", async (c) => {
    const map = AC_EVO_FREE_ROAM_MAPS.find((entry) => entry.key === c.req.param("map"));
    const kind = c.req.param("kind");
    if (!map || !isKind(kind)) return c.json(UNKNOWN, 404);
    // The catalogue lists Time Attack runs per route; sprint race runs are listed on the Sessions page.
    const runs = kind === "time-attack" ? await getTimeAttackRuns(map.key) : [];
    const response: TimeAttackRoutesResponse = {
      routes: getAcEvoFreeRoamRoutes(map, kind).map((route) => {
        const routeRuns = runs.filter((run) => run.routeId === route.id);
        // Runs arrive fastest first, so a route's first valid run is its best; invalid runs still count as runs.
        const best = routeRuns.find((run) => run.isValid);
        return {
          id: route.id,
          name: route.name,
          checkpointCount: route.gates.filter((gate) => gate.kind === "checkpoint").length,
          lengthM: timeAttackRouteFacts(route).lengthM,
          cornerCount: timeAttackRouteFacts(route).segments.filter((segment) => segment.kind === "corner").length,
          outline: route.path.filter((_, index, path) => index % OUTLINE_STEP === 0 || index === path.length - 1),
          runCount: routeRuns.length,
          best: best ? { lapId: best.lapId, totalMs: best.totalMs, carId: best.carId, carName: carName(best.carId), recordedAt: best.recordedAt } : null,
        };
      }),
    };
    return c.json(response);
  })
  .get("/api/ac-evo/free-roam/:map/routes/:kind/:routeId", async (c) => {
    const map = AC_EVO_FREE_ROAM_MAPS.find((entry) => entry.key === c.req.param("map"));
    const kind = c.req.param("kind");
    const route = map && isKind(kind) ? getAcEvoFreeRoamRoutes(map, kind).find((entry) => entry.id === c.req.param("routeId")) : undefined;
    if (!map || !route) return c.json(UNKNOWN, 404);
    const facts = timeAttackRouteFacts(route);
    // Runs are laps of the map's free-roam session: serve them like the track Laps table does,
    // with the route's sectors timed from the checkpoint splits.
    const runs = kind === "time-attack" ? await getTimeAttackRuns(map.key, route.id) : [];
    const lapsById = new Map(runs.length ? (await getLapSummariesByTrack(map.id, "ac-evo")).map((lap) => [lap.lapId, lap]) : []);
    const response: TimeAttackRouteResponse = {
      route: { id: route.id, name: route.name, gates: route.gates, path: route.path, leftEdge: route.leftEdge, rightEdge: route.rightEdge, ...facts },
      laps: runs.flatMap((run) => {
        const lap = lapsById.get(run.lapId);
        return lap ? [{ ...toTrackLap(lap), sectorTimes: runSectorTimes(route, run.splitsMs, run.totalMs) }] : [];
      }),
    };
    return c.json(response);
  });
