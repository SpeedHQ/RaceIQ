import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { isRunningStart, MIN_INCOMPLETE_LAP_SECONDS, resolveIncompleteLapTime } from "@raceiq/telemetry-core/processor/ordinal-engine";

/** Minimum cooldown capture span kept as an untimed lap. */
const MIN_COOLDOWN_SPAN_MS = 10_000;

/** AMS2 reports a negative timer when it clears timing; that is not a new lap. */
export function isAMS2RunningStart(previous: TelemetryPacket, packet: TelemetryPacket): boolean {
  return packet.CurrentLap >= 0 && isRunningStart(previous, packet);
}

function hasFrozenCooldownTimer(packets: readonly TelemetryPacket[]): boolean {
  const first = packets[0];
  if (first?.ams2?.sessionType !== "race" || !first.ams2.finished ||
      packets.length < 2 || !Number.isFinite(first.CurrentLap) || first.CurrentLap <= 0) return false;
  // The owned lap window begins in the finished phase and the timer never
  // advances within it. This also works on an exported cooldown-only window.
  return packets.every(packet => packet.ams2?.finished === true &&
    packet.sessionUID === first.sessionUID && packet.LapNumber === first.LapNumber &&
    packet.CurrentLap === first.CurrentLap);
}

/**
 * Cooldown laps keep a frozen finish time, so they are recorded with zero
 * (no time, the stored-lap convention) once they span MIN_COOLDOWN_SPAN_MS.
 * AMS2 also clears the timer at pit entry, so the last measured time stands
 * for the inlap.
 */
export function resolveAMS2IncompleteLapTime(packets: readonly TelemetryPacket[]): number | null {
  if (hasFrozenCooldownTimer(packets)) {
    return packets.at(-1)!.TimestampMS - packets[0]!.TimestampMS >= MIN_COOLDOWN_SPAN_MS ? 0 : null;
  }
  const last = packets.at(-1);
  if (last?.ams2?.inPits && last.CurrentLap < 0) {
    const elapsed = packets.findLast(packet => packet.LapNumber === last.LapNumber &&
      packet.sessionUID === last.sessionUID && Number.isFinite(packet.CurrentLap) && packet.CurrentLap >= 0)?.CurrentLap ?? 0;
    return elapsed >= MIN_INCOMPLETE_LAP_SECONDS ? elapsed : null;
  }
  return resolveIncompleteLapTime(packets);
}
