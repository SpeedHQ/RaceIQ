import { GRAPHICS_EVO, SESSION_STATE } from "@raceiq/capture-formats/ac-evo/structs";
import { AC_EVO_FREE_ROAM_MAPS, type AcEvoFreeRoamMap } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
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
