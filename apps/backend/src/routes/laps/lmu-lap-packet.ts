import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** `playerCarIndex` only locates the player inside the competitor lists, so it goes with them. */
const describesOtherCars = (field: string) => field.startsWith("competitor") || field === "playerCarIndex";

/** The player's own telemetry: no session context and no values for other cars. */
export function lmuLapPacket({ lmuContext: _sessionContext, ...packet }: TelemetryPacket) {
  if (!packet.lmu) return packet;
  return { ...packet, lmu: Object.fromEntries(Object.entries(packet.lmu).filter(([field]) => !describesOtherCars(field))) };
}
