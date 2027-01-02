import { classifyPitCycleLap, type PitCycleReason } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";

/**
 * LMU publishes the new `LastLap` some time after the line, so the first packet of the next lap
 * can still carry the previous lap's time. With a full buffer, an unchanged value is stale and the
 * native lap timer peak is used instead.
 */
function resolveLMULapTime(packets: readonly TelemetryPacket[], firstPacket: TelemetryPacket): number {
  const reported = firstPacket.LastLap;
  if (packets.length <= 30) return reported > 0 ? reported : 0;
  if (reported > 0 && reported !== packets.at(-1)!.LastLap) return reported;
  return packets.reduce((peak, packet) => Math.max(peak, packet.CurrentLap), 0);
}

export function resolveLMUInvalidReason(packets: readonly TelemetryPacket[], completedLapCount = 0): string | null {
  if (packets.some(packet => packet.lmu?.lapInvalidated)) return "game-invalidated";
  if (completedLapCount === 0 && packets[0]?.lmu?.inPits === true) return "incomplete";
  return null;
}

function classifyLMUPitCycle(packets: readonly TelemetryPacket[], completedLapCount = 0): PitCycleReason | null {
  if (completedLapCount === 0 && packets[0]?.lmu?.inPits === true) return null;
  return classifyPitCycleLap(packets);
}

/** During a lap, LMU's `lastSector` fields still hold the previous lap's splits; `currentSector` fields hold this lap's. */
function resolveLMUSectors(packets: readonly TelemetryPacket[], lapTime: number): number[] | undefined {
  const native = packets.findLast((packet) => (packet.lmu?.currentSector1 ?? 0) > 0 && (packet.lmu?.currentSector2 ?? 0) > 0);
  if (native?.lmu?.currentSector1 === undefined || native.lmu.currentSector2 === undefined) return undefined;
  const s1 = native.lmu.currentSector1;
  const s2 = native.lmu.currentSector2 - s1;
  const s3 = lapTime - native.lmu.currentSector2;
  return Number.isFinite(lapTime) && s2 > 0 && s3 > 0 ? [s1, s2, s3] : undefined;
}

export const LMU_LAP_DETECTOR_POLICY: LapDetectorPolicy = {
  resolveLapTime: resolveLMULapTime,
  classifyPitCycle: classifyLMUPitCycle,
  invalidReason: resolveLMUInvalidReason,
  resolveSectors: resolveLMUSectors,
};
