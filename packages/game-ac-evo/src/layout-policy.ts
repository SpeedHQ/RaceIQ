import { STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { readCString } from "./utils";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";


export function isAcEvoTouristLayout(
  packet: Pick<TelemetryPacket, "gameId" | "acEvoIdentity">,
): boolean {
  const identity = packet.acEvoIdentity;
  return packet.gameId === "ac-evo"
    && identity !== undefined
    && identity.trackName.trim().normalize("NFC").toLowerCase() === "nurburgring"
    && identity.trackConfiguration.trim().normalize("NFC").toLowerCase() === "touristenfahrten";
}

const IDENTITY_START = STATIC_EVO.track.offset;
const IDENTITY_END = STATIC_EVO.track_configuration.offset + STATIC_EVO.track_configuration.size;
let cachedIdentity: Buffer | undefined;
let cachedFreeRoam = false;

/**
 * Whether the static block names a free-roam map from `AC_EVO_FREE_ROAM_MAPS`. Free roam only shows live
 * unless a Time Attack run is in progress. The identity is static, so the result is cached until its bytes change.
 */
export function isAcEvoFreeRoam(staticData: Buffer): boolean {
  const identity = staticData.subarray(IDENTITY_START, IDENTITY_END);
  if (cachedIdentity && identity.equals(cachedIdentity)) return cachedFreeRoam;
  const track = readCString(staticData, STATIC_EVO.track.offset, STATIC_EVO.track.size).trim().toLowerCase();
  const configuration = readCString(staticData, STATIC_EVO.track_configuration.offset, STATIC_EVO.track_configuration.size).trim().toLowerCase();
  cachedFreeRoam = AC_EVO_FREE_ROAM_MAPS.some((map) => map.name.toLowerCase() === track && map.variant.toLowerCase() === configuration);
  cachedIdentity = Buffer.from(identity);
  return cachedFreeRoam;
}
