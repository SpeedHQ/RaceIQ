import { detectLapReset } from "@raceiq/telemetry-core/processor/boundaries";
import { DEFAULT_LAP_DETECTOR_POLICY, type LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

function f1FlashbackReplay(packets: TelemetryPacket[]): TelemetryPacket[] {
  let kept: TelemetryPacket[] | undefined;
  for (let i = 1; i < packets.length; i++) {
    const packet = packets[i]!;
    let previous = packets[i - 1]!;
    if (previous.LapNumber === packet.LapNumber && packet.TimestampMS < previous.TimestampMS) {
      // The game replaces this span of the lap after a flashback. Keep the
      // original capture intact and remove the abandoned attempt from replay.
      kept ??= packets.slice(0, i);
      while (kept.length && previous.LapNumber === packet.LapNumber && previous.TimestampMS >= packet.TimestampMS) {
        kept.pop();
        previous = kept[kept.length - 1]!;
      }
    }
    kept?.push(packet);
  }
  return kept ?? packets;
}

export const F1_2025_LAP_DETECTOR_POLICY: LapDetectorPolicy = {
  ...DEFAULT_LAP_DETECTOR_POLICY,
  resolveLapReset(previous, lastLastLap, packet) {
    // A flashback replaces part of the lap, so the buffer must survive it.
    if (previous.LapNumber === packet.LapNumber && packet.TimestampMS < previous.TimestampMS) return { action: "none" };
    return detectLapReset(previous, lastLastLap, packet);
  },
  continuesSession(reason, session, packet) {
    return reason === "lap-number-reset" && !!session.sessionUID && session.sessionUID !== "0" && session.sessionUID === packet.sessionUID;
  },
  isRepeatedFinish: (lapNumber, completedLaps) => completedLaps.has(lapNumber),
  replayPackets: f1FlashbackReplay,
};
