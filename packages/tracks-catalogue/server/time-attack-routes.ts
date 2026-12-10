import { Hono } from "hono";
import { getLapSummariesByTrack } from "@raceiq/backend-core/db/lap-read-queries";
import { getTimeAttackRuns, type TimeAttackRunRow } from "@raceiq/db/time-attack-queries";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAcEvoFreeRoamRoutes, timeAttackRouteFacts, type FreeRoamRouteKind, type TimeAttackSector } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { resolveCarName } from "@raceiq/game-catalogs/racing/cars/resolve-name";
import { tryGetServerGame } from "@raceiq/game-sdk/games/registry";
import type { TimeAttackRouteResponse, TimeAttackRoutesResponse } from "../contracts/time-attack";
import { toTrackLap } from "./track-laps";

const UNKNOWN = { error: "Unknown free-roam route" } as const;
// Path points are about 5 m apart; every 4th keeps a card outline faithful at a quarter of the size.
const OUTLINE_STEP = 4;

const carName = (carId: string) => tryGetServerGame("ac-evo")?.getCarName(carId) ?? resolveCarName(carId, "ac-evo");

/** Run timer at a gate, ms: 0 at the start, the run time at the finish, the checkpoint split between. */
function timerAt(run: TimeAttackRunRow, gate: number, finishGate: number): number | null {
  if (gate === 0) return 0;
  if (gate === finishGate) return run.totalMs;
  return run.splitsMs[gate - 1] ?? null;
}

/** A sector's time in seconds, or 0 when a checkpoint bounding it was missed. */
function sectorSeconds(run: TimeAttackRunRow, sector: TimeAttackSector, finishGate: number): number {
  const from = timerAt(run, sector.fromGate, finishGate);
  const to = timerAt(run, sector.toGate, finishGate);
  return from === null || to === null ? 0 : (to - from) / 1000;
}

const KINDS: readonly string[] = ["time-attack", "sprint-race"] satisfies FreeRoamRouteKind[];
const isKind = (kind: string): kind is FreeRoamRouteKind => KINDS.includes(kind);

/** AC EVO free-roam Time Attack and sprint race routes with their history; see docs/plans/ac-evo-time-attack-contract.md. */
export const timeAttackRoutes = new Hono()
  .get("/api/ac-evo/free-roam/:map/routes/:kind", async (c) => {
    const map = AC_EVO_FREE_ROAM_MAPS.find((entry) => entry.key === c.req.param("map"));
    const kind = c.req.param("kind");
    if (!map || !isKind(kind)) return c.json(UNKNOWN, 404);
    // Only Time Attack runs are recorded per route.
    const runs = kind === "time-attack" ? await getTimeAttackRuns(map.key) : [];
    const response: TimeAttackRoutesResponse = {
      routes: getAcEvoFreeRoamRoutes(map, kind).map((route) => {
        // Runs arrive fastest first, so a route's first run is its best.
        const routeRuns = runs.filter((run) => run.routeId === route.id);
        const best = routeRuns[0];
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
    const finishGate = route.gates.length - 1;
    // Runs are laps of the map's free-roam session: serve them like the track Laps table does,
    // with the route's sectors timed from the checkpoint splits.
    const runs = kind === "time-attack" ? await getTimeAttackRuns(map.key, route.id) : [];
    const lapsById = new Map(runs.length ? (await getLapSummariesByTrack(map.id, "ac-evo")).map((lap) => [lap.lapId, lap]) : []);
    const response: TimeAttackRouteResponse = {
      route: { id: route.id, name: route.name, gates: route.gates, path: route.path, ...facts },
      laps: runs.flatMap((run) => {
        const lap = lapsById.get(run.lapId);
        return lap ? [{ ...toTrackLap(lap), sectorTimes: facts.sectors.map((sector) => sectorSeconds(run, sector, finishGate)) }] : [];
      }),
    };
    return c.json(response);
  });
