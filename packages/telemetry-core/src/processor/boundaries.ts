import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const SESSION_TIMEOUT_MS = 5 * 60_000;

export interface SessionSnapshot {
  carId: number | string;
  trackId: number | string;
  sessionUID?: string;
}

export type SessionBoundaryReason =
  | "no-session"
  | "session-uid-changed"
  | "lap-number-reset"
  | "distance-reset"
  | "car-changed"
  | "track-changed"
  | "silence-timeout";

export function detectSessionBoundary(
  session: SessionSnapshot | null,
  currentLapNumber: number,
  lastBufferedDistance: number | null,
  lastPacketTime: number,
  packet: TelemetryPacket,
  now: number,
): SessionBoundaryReason | null {
  if (!session) return "no-session";
  if (packet.sessionUID && session.sessionUID && packet.sessionUID !== session.sessionUID) {
    return "session-uid-changed";
  }
  // A flashback can return to lap 1 without changing the F1 session.
  const sameF1Session = packet.gameId === "f1-2025" && !!session.sessionUID && session.sessionUID !== "0" && packet.sessionUID === session.sessionUID;
  if (!sameF1Session && currentLapNumber > 1 && packet.LapNumber === 1 && packet.LapNumber < currentLapNumber) {
    return "lap-number-reset";
  }
  if (!session.sessionUID && lastBufferedDistance !== null && lastBufferedDistance > 1000 && packet.DistanceTraveled < 500) {
    return "distance-reset";
  }
  if (packet.carId !== session.carId) return "car-changed";
  if (packet.trackId !== session.trackId) return "track-changed";
  if (!session.sessionUID && lastPacketTime > 0 && now - lastPacketTime > SESSION_TIMEOUT_MS) {
    return "silence-timeout";
  }
  return null;
}

export type LapBoundaryResult =
  | { action: "complete" }
  | { action: "complete-skip"; invalidReason: string }
  | { action: "reset-rewind" };

export function detectLapBoundary(currentLapNumber: number, packet: TelemetryPacket): LapBoundaryResult {
  if (packet.LapNumber < currentLapNumber) return { action: "reset-rewind" };
  if (packet.LapNumber > currentLapNumber + 1) {
    return { action: "complete-skip", invalidReason: `lap skip (${currentLapNumber} → ${packet.LapNumber})` };
  }
  return { action: "complete" };
}

export type LapResetResult =
  | { action: "reset-untimed-lap" }
  | { action: "none" }
  | { action: "complete-final-lap" }
  | { action: "reset-restart" };

/** GT7 can hold lap 1 throughout an outlap; the native clock identifies the real start. */
export function isGT7NativeLapStart(previous: TelemetryPacket, packet: TelemetryPacket): boolean {
  return packet.gameId === "gt7" && packet.gt7?.nativeLapStarted === true &&
    previous.LapNumber === packet.LapNumber && previous.CurrentLap === 0;
}

export function detectLapReset(
  lastBufferedPacket: TelemetryPacket,
  lastLastLap: number,
  packet: TelemetryPacket,
): LapResetResult {
  if (isGT7NativeLapStart(lastBufferedPacket, packet)) return { action: "reset-untimed-lap" };
  const lapTimeReset = lastBufferedPacket.CurrentLap > 5 && packet.CurrentLap === 0;
  const distanceDrop = lastBufferedPacket.DistanceTraveled - packet.DistanceTraveled > 500;
  if (!lapTimeReset && !distanceDrop) return { action: "none" };
  const lastLapChanged = packet.LastLap > 0 && lastLastLap > 0 && packet.LastLap !== lastLastLap;
  return lastLapChanged ? { action: "complete-final-lap" } : { action: "reset-restart" };
}
