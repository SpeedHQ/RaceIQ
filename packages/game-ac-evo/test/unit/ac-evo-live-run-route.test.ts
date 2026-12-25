import { describe, expect, test } from "bun:test";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAcEvoFreeRoamRoutes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { createLiveRunRouteTracker, TIME_ATTACK_FINISH_PHASE, TIME_ATTACK_RUN_PHASE } from "../../src/time-attack";

const map = AC_EVO_FREE_ROAM_MAPS[0]!;
const route = getAcEvoFreeRoamRoutes(map, "time-attack")[0]!;

const frame = (trackId: string, phase: string, x: number, z: number, currentLap = 0.5) =>
  ({ gameId: "ac-evo", trackId, PositionX: x, PositionZ: z, CurrentLap: currentLap, acc: { acEvo: { sessionPhase: phase } } }) as unknown as TelemetryPacket;

describe("AC EVO live run route", () => {
  test("a run starting at a route spawn names that route until the run ends", () => {
    const track = createLiveRunRouteTracker();
    expect(track(frame(map.id, "Waiting", route.spawn.x, route.spawn.z))).toBeNull();
    const expected = { mapName: map.name, routeName: route.name, routeId: route.id };
    expect(track(frame(map.id, TIME_ATTACK_RUN_PHASE, route.spawn.x, route.spawn.z))).toEqual(expected);
    expect(track(frame(map.id, TIME_ATTACK_RUN_PHASE, route.spawn.x + 500, route.spawn.z + 500, 30))).toEqual(expected);
    expect(track(frame(map.id, TIME_ATTACK_FINISH_PHASE, route.spawn.x, route.spawn.z))).toBeNull();
  });

  test("a circuit session yields no route", () => {
    const track = createLiveRunRouteTracker();
    expect(track(frame("monza", TIME_ATTACK_RUN_PHASE, route.spawn.x, route.spawn.z))).toBeNull();
  });

  test("a run starting away from every route yields no route", () => {
    const track = createLiveRunRouteTracker();
    expect(track(frame(map.id, TIME_ATTACK_RUN_PHASE, 1e7, 1e7))).toBeNull();
  });
});
