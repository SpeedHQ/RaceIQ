import { classifyLMUPitCycle, resolveLMULapTime, resolveLMUInvalidReason } from "./kunos-policy";
import { classifyPitCycleLap, type PitCycleReason } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { carriedLapFrames } from "@raceiq/analysis-core/racing/laps/lap-clock";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapResetResult } from "./boundaries";
export interface LapDetectorPolicy {
  resolveLapReset?(previous: TelemetryPacket, lastLastLap: number, packet: TelemetryPacket): LapResetResult;
  timingSource?(packets: readonly TelemetryPacket[], next: TelemetryPacket): "native" | "derived-boundary" | null;
  resolveLapTime(packets: readonly TelemetryPacket[], newLapFirstPacket: TelemetryPacket): number;
  classifyPitCycle(packets: readonly TelemetryPacket[], completedLapCount: number): PitCycleReason | null;
  invalidReason?(packets: readonly TelemetryPacket[], completedLapCount: number, next?: TelemetryPacket): string | null;
  /** Running-start rule for timer resets; defaults to the ordinal engine's `isRunningStart`. */
  isRunningStart?(previous: TelemetryPacket, packet: TelemetryPacket): boolean;
  /** Recorded time for a lap that ends without crossing the line, or null to drop it. */
  resolveIncompleteLapTime?(packets: readonly TelemetryPacket[]): number | null;
  /** Pit-cycle evidence for a lap that ends without crossing the line. */
  classifyIncompletePitCycle?(packets: readonly TelemetryPacket[]): PitCycleReason | null;
}

export interface LapQualityResult {
  valid: boolean;
  reason: string | null;
}

export const DEFAULT_LAP_DETECTOR_POLICY: LapDetectorPolicy = {
  resolveLapTime(_packets, newLapFirstPacket) {
    return newLapFirstPacket.LastLap > 0 ? newLapFirstPacket.LastLap : 0;
  },
  classifyPitCycle(packets) {
    return classifyPitCycleLap(packets);
  },
};

export const LMU_LAP_DETECTOR_POLICY: LapDetectorPolicy = {
  resolveLapTime: resolveLMULapTime,
  classifyPitCycle: classifyLMUPitCycle,
  invalidReason: resolveLMUInvalidReason,
};

export function mergePitCycleReason(current: PitCycleReason | null, next: PitCycleReason | null): PitCycleReason | null {
  if (!current) return next;
  if (!next || current === next) return current;
  return "pit lap";
}

export function assessLapRecording(
  packets: readonly TelemetryPacket[],
  lapTime: number,
  options: { closed?: boolean } = {},
): LapQualityResult {
  const closed = options.closed ?? true;
  if (packets.length < 30) return { valid: false, reason: "too few telemetry packets" };
  const first = packets[0]!;
  const last = packets[packets.length - 1]!;
  const wrapped = last.gameId === "raceroom" && !!last.raceroom && packets.slice(-4, -1).some(p =>
    p.gameId === "raceroom" && !!p.raceroom && p.raceroom.trackLengthM === last.raceroom!.trackLengthM &&
    p.raceroom.lapFraction > 0.98 && last.raceroom!.lapFraction < 0.02);
  const lapDistance = last.DistanceTraveled + (wrapped ? last.raceroom!.trackLengthM : 0) - first.DistanceTraveled;
  if (lapDistance < 100) return { valid: false, reason: "telemetry distance too short" };

  // Frames carried past the line still read the previous lap's clock.
  let peakTelemetryLapTime = -Infinity;
  for (let index = carriedLapFrames(packets)?.count ?? 0; index < packets.length; index++) {
    peakTelemetryLapTime = Math.max(peakTelemetryLapTime, packets[index]!.CurrentLap);
  }
  if (peakTelemetryLapTime > 0 && Math.abs(peakTelemetryLapTime - lapTime) > 2) {
    return { valid: false, reason: "telemetry lap time mismatch" };
  }
const capturedAMS2RaceStart =
  first.gameId === "ams2" &&
  first.ams2?.sessionType === "race" &&
  first.LapNumber === 1 &&
  first.CurrentLap <= 0;

if (closed && first.gameId !== "acc" && !capturedAMS2RaceStart) {
    const dx = last.PositionX - first.PositionX;
    const dz = last.PositionZ - first.PositionZ;
    if (Math.sqrt(dx * dx + dz * dz) > 20) {
      return { valid: false, reason: "start/end positions too far apart" };
    }
  }
  return { valid: true, reason: null };
}
