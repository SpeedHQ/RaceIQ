import { detectLapReset } from "@raceiq/telemetry-core/processor/boundaries";
import { classifyPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";


export function resolveRaceRoomTiming(packets: readonly TelemetryPacket[], next: TelemetryPacket) {
  if (Number.isFinite(next.LastLap) && next.LastLap > 0) return { seconds: next.LastLap, source: "native" as const };
  const first = packets[0], last = packets.at(-1);
  if (!first || !last || next.raceroom?.previousLapValid !== false ||
      next.LapNumber !== first.LapNumber + 1 || last.LapNumber !== first.LapNumber ||
      first.CurrentLap < 0 || first.CurrentLap > 0.25 || next.CurrentLap < 0 || next.CurrentLap > 0.25 ||
      (first.raceroom?.lapFraction ?? 1) > 0.02 || (next.raceroom?.lapFraction ?? 1) > 0.02 ||
      !packets.some(p => (p.raceroom?.lapFraction ?? 0) > 0.98)) return null;
  const all = [...packets, next];
  for (let index = 0; index < all.length; index++) {
    const p = all[index];
    if (p.raceroom?.timingContinuity !== first.raceroom?.timingContinuity || p.sessionUID !== first.sessionUID || p.carId !== first.carId || p.trackId !== first.trackId ||
        (index < packets.length && p.LapNumber !== first.LapNumber) || p.raceroom?.inPits || p.gameId !== "raceroom" || !Number.isFinite(p.CurrentRaceTime)) return null;
    if (index) {
      const previous = all[index - 1];
      const simulationStep = p.CurrentRaceTime - previous.CurrentRaceTime;
      const recordedStep = (p.TimestampMS - previous.TimestampMS) / 1000;
      const distance = Math.hypot(p.PositionX - previous.PositionX, p.PositionY - previous.PositionY, p.PositionZ - previous.PositionZ);
      if (!Number.isFinite(distance) || distance > Math.max(50, Math.max(p.Speed, previous.Speed) * Math.max(0, simulationStep) + 25)) return null;
      if (simulationStep < 0 || simulationStep > 0.25 || recordedStep < 0 || recordedStep > 0.25 ||
          Math.abs(recordedStep - simulationStep) > 0.1) return null;
    }
  }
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
