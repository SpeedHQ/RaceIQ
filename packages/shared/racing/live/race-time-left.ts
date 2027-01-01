import { getGame } from "../../games/registry";
import type { TelemetryPacket } from "../../telemetry/types";

const UNLIMITED_SESSION_SECONDS = 604800;

function normalized(seconds: number | null | undefined): number | null {
  return seconds != null && Number.isFinite(seconds) && seconds > 0 && seconds < UNLIMITED_SESSION_SECONDS ? seconds : null;
}

function msToSeconds(ms: number | null | undefined): number | null {
  return ms == null ? null : normalized(ms / 1000);
}

export function raceTimeLeftSeconds(packet: TelemetryPacket): number | null {
  switch (packet.gameId) {
    case "ac-evo": return msToSeconds(packet.acc?.acEvo?.sessionTimeLeftMs ?? packet.acc?.sessionTimeLeftMs);
    case "acc": return msToSeconds(packet.acc?.sessionTimeLeftMs);
    case "f1-2025": return msToSeconds(packet.f1?.sessionTimeLeftMs);
    case "iracing": return normalized(packet.iracing?.sessionTimeRemain);
    default: return null;
  }
}

type RaceSessionKind = "race" | "other" | "unknown";

export function raceSessionKind(packet: TelemetryPacket): RaceSessionKind {
  if (packet.gameId !== "ac-evo") return "unknown";
  const type = packet.acc?.acEvo?.sessionType;
  if (type == null || type === "" || type === "unknown") return "unknown";
  return type === "race" ? "race" : "other";
}

/** The lap being driven as the driver counts it, from 1. */
export function raceLap({ gameId, LapNumber }: Pick<TelemetryPacket, "gameId" | "LapNumber">): number {
  return LapNumber + 1 - (getGame(gameId).telemetry.lapNumberBase ?? 1);
}

export function raceTotalLaps(packet: TelemetryPacket): number | null {
  const laps = packet.gameId === "ac-evo" ? packet.acc?.acEvo?.sessionTotalLaps ?? packet.acc?.totalLaps
    : packet.gameId === "acc" ? packet.acc?.totalLaps
    : packet.gameId === "f1-2025" ? packet.f1?.totalLaps
    : packet.gameId === "fm-2023" ? packet.screenTotalLaps
    : null;
  return laps != null && Number.isFinite(laps) && laps > 0 ? laps : null;
}
