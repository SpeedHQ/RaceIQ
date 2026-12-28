import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** Attach recorder UTC separately from simulator time; Kunos and GT7 lack an independent source clock. */
export function applyFrameTime(packet: Pick<TelemetryPacket, "gameId" | "TimestampMS" | "extendedRaceIQ">, frameTimeMs?: number): void {
  if (frameTimeMs === undefined) return;
  (packet.extendedRaceIQ ??= {}).frameTimeMs = frameTimeMs;
  if (packet.gameId === "acc" || packet.gameId === "ac-evo" || packet.gameId === "gt7") packet.TimestampMS = frameTimeMs;
}
