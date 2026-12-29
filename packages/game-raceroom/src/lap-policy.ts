import { detectLapReset } from "@raceiq/telemetry-core/processor/boundaries";
import { classifyPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";

const isShortStep = (seconds: number): boolean => seconds >= 0 && seconds <= 0.25;

function isAtLapStart(packet: TelemetryPacket): boolean {
  return isShortStep(packet.CurrentLap) && (packet.raceroom?.lapFraction ?? 1) <= 0.02;
}

function isCompleteLap(packets: readonly TelemetryPacket[], first: TelemetryPacket, next: TelemetryPacket): boolean {
  return next.LapNumber === first.LapNumber + 1 && isAtLapStart(first) && isAtLapStart(next) &&
    packets.every(packet => packet.LapNumber === first.LapNumber) &&
    packets.some(packet => (packet.raceroom?.lapFraction ?? 0) > 0.98);
}

function isSameDrive(packet: TelemetryPacket, first: TelemetryPacket): boolean {
  return packet.gameId === "raceroom" && packet.raceroom?.timingContinuity === first.raceroom?.timingContinuity &&
    packet.sessionUID === first.sessionUID && packet.carId === first.carId && packet.trackId === first.trackId &&
    !packet.raceroom?.inPits && Number.isFinite(packet.CurrentRaceTime);
}

function isContinuousStep(previous: TelemetryPacket, packet: TelemetryPacket): boolean {
  const simulationStep = packet.CurrentRaceTime - previous.CurrentRaceTime;
  const recordedStep = (packet.TimestampMS - previous.TimestampMS) / 1000;
  const distance = Math.hypot(packet.PositionX - previous.PositionX, packet.PositionY - previous.PositionY, packet.PositionZ - previous.PositionZ);
  return isShortStep(simulationStep) && isShortStep(recordedStep) && Math.abs(recordedStep - simulationStep) <= 0.1 &&
    distance <= Math.max(50, Math.max(packet.Speed, previous.Speed) * simulationStep + 25);
}

export function resolveRaceRoomTiming(packets: readonly TelemetryPacket[], next: TelemetryPacket) {
  if (Number.isFinite(next.LastLap) && next.LastLap > 0) return { seconds: next.LastLap, source: "native" as const };
  const first = packets[0];
  if (!first || next.raceroom?.previousLapValid !== false || !isCompleteLap(packets, first, next)) return null;
  let previous = first;
  for (const packet of packets) {
    if (!isSameDrive(packet, first) || !isContinuousStep(previous, packet)) return null;
    previous = packet;
  }
  if (!isSameDrive(next, first) || !isContinuousStep(previous, next)) return null;
  const seconds = next.CurrentRaceTime - next.CurrentLap - (first.CurrentRaceTime - first.CurrentLap);
  return Number.isFinite(seconds) && seconds >= 10 ? { seconds, source: "derived-boundary" as const } : null;
}

export const RACE_ROOM_LAP_POLICY: LapDetectorPolicy = {
  resolveLapReset(previous, lastLastLap, packet) {
    if (previous.raceroom && packet.raceroom && previous.LapNumber === packet.LapNumber &&
        previous.raceroom.lapFraction > 0.98 && packet.raceroom.lapFraction < 0.02) return { action: "none" };
    return detectLapReset(previous, lastLastLap, packet);
  },
  resolveLapTime: (packets, next) => resolveRaceRoomTiming(packets, next)?.seconds ?? 0,
  timingSource: (packets, next) => resolveRaceRoomTiming(packets, next)?.source ?? null,
  isRunningStart: (previous, packet) => previous.CurrentLap > 5 && packet.CurrentLap >= 0 && packet.CurrentLap < 1 &&
    (packet.raceroom?.lapFraction ?? 1) < 0.02,
  classifyPitCycle: packets => classifyPitCycleLap(packets),
  invalidReason(packets, _completed, next) {
    const last = packets.at(-1);
    const previousValid = last && next?.LapNumber === last.LapNumber + 1
      ? next.raceroom?.previousLapValid : undefined;
    const invalid = previousValid === undefined
      ? packets.some(packet => packet.raceroom?.lapInvalidated)
      : !previousValid;
    return invalid ? "game-invalidated" : null;
  },
};
