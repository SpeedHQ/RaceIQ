import { STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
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

/** Eifel Free Roam is live-only: RaceIQ shows it on the dashboard but never records it. */
export function isAcEvoFreeRoam(staticData: Buffer): boolean {
  const track = readCString(staticData, STATIC_EVO.track.offset, STATIC_EVO.track.size);
  const configuration = readCString(staticData, STATIC_EVO.track_configuration.offset, STATIC_EVO.track_configuration.size);
  return track.trim().toLowerCase() === "eifel" && configuration.trim().toLowerCase() === "freeroam";
}
