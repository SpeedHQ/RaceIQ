import { GRAPHICS_EVO, SESSION_STATE } from "@raceiq/capture-formats/ac-evo/structs";
import { AC_EVO_FREE_ROAM_MAPS, type AcEvoFreeRoamMap } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getAllAcEvoFreeRoamRoutes, matchTimeAttackRun } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import type { LiveRunRoute } from "@raceiq/shared/telemetry/live/contracts";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { readCString } from "./utils";

/**
 * Free-roam Time Attack phases (graphics session-state phase name). A run is `Session`; the finish
 * gate moves the game to `Waiting_For_PitBox` with the run timer frozen. See
 * docs/plans/ac-evo-time-attack-contract.md.
 */
export const TIME_ATTACK_RUN_PHASE = "Session";
export const TIME_ATTACK_FINISH_PHASE = "Waiting_For_PitBox";

export function readAcEvoSessionPhase(graphics: Buffer): string {
  return readCString(graphics, GRAPHICS_EVO.session_state_base.offset + SESSION_STATE.phase_name, 33);
}

/** The free-roam map an AC EVO packet is driving on, if any. */
export function acEvoFreeRoamMap(packet: Pick<TelemetryPacket, "gameId" | "trackId">): AcEvoFreeRoamMap | undefined {
  if (packet.gameId !== "ac-evo") return undefined;
  const trackId = packet.trackId.toLowerCase();
  return AC_EVO_FREE_ROAM_MAPS.find((map) => map.id.toLowerCase() === trackId);
}

/** A saved run's route is matched from frames after its timer starts; the live match looks no further into the run. */
const LIVE_ROUTE_MATCH_WINDOW_S = 2;

/**
 * The route of the free-roam run in progress, matched with the same rule as a saved run from the frames where its
 * timer starts, and dropped as soon as the run phase ends or the car leaves free roam.
 */
export function createLiveRunRouteTracker(): (packet: TelemetryPacket) => LiveRunRoute | null {
  let path: { x: number; z: number; timeMs: number }[] = [];
  let route: LiveRunRoute | null = null;
  return (packet) => {
    const map = acEvoFreeRoamMap(packet);
    if (!map || packet.acc?.acEvo?.sessionPhase !== TIME_ATTACK_RUN_PHASE) {
      path = [];
      route = null;
      return null;
    }
    if (!route && packet.CurrentLap > 0 && packet.CurrentLap <= LIVE_ROUTE_MATCH_WINDOW_S) {
      path.push({ x: packet.PositionX, z: packet.PositionZ, timeMs: Math.round(packet.CurrentLap * 1000) });
      const match = matchTimeAttackRun(getAllAcEvoFreeRoamRoutes(map), path);
      if (match) route = { mapName: map.name, routeName: match.route.name, routeId: match.route.id };
    }
    return route;
  };
}
