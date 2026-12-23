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

function historySectorTimes(packets: readonly TelemetryPacket[], lapNumber: number): { s1: number; s2: number } | undefined {
  for (let i = packets.length - 1; i >= 0; i--) {
    const entry = packets[i]!.f1?.lapSectors?.[lapNumber];
    if (entry && entry.s1 > 0 && entry.s2 > 0 && entry.s3 > 0) return { s1: entry.s1, s2: entry.s2 };
  }
  return undefined;
}

function packetSectorTimes(packets: readonly TelemetryPacket[], lapNumber: number): { s1: number; s2: number } {
  let s1 = 0, s2 = 0;
  for (const p of packets) {
    if (p.LapNumber !== lapNumber) continue;
    if ((p.f1?.sector1Time ?? 0) > 0) s1 = p.f1!.sector1Time;
    if ((p.f1?.sector2Time ?? 0) > 0) s2 = p.f1!.sector2Time;
  }
  return { s1, s2 };
}

function resolveF1Sectors(packets: readonly TelemetryPacket[], lapTime: number): number[] | null {
  let completedLapNum = 0;
  for (const packet of packets) completedLapNum = Math.max(completedLapNum, packet.LapNumber ?? 0);
  const history = completedLapNum > 0 ? historySectorTimes(packets, completedLapNum) : undefined;
  const { s1, s2 } = history ?? packetSectorTimes(packets, completedLapNum);
  if (s1 === 0 || s2 === 0) return null;
  const s3 = lapTime - s1 - s2;
  return s3 <= 0 ? null : [s1, s2, s3];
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
  resolveSectors: resolveF1Sectors,
};
