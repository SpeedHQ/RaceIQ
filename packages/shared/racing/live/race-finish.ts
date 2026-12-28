import type { TelemetryPacket } from "../../telemetry/types";
import type { LivePitData } from "./types";
import { raceTimeLeftSeconds, raceTotalLaps } from "./race-time-left";

export type RaceFinishFields = Pick<LivePitData, "raceTimeLeftSeconds" | "raceLapsRemaining" | "raceLapsRemainingSource" | "fuelToFinish" | "fuelToAdd" | "pitRequired">;

export const EMPTY_RACE_FINISH: RaceFinishFields = {
  raceTimeLeftSeconds: null,
  raceLapsRemaining: null,
  raceLapsRemainingSource: null,
  fuelToFinish: null,
  fuelToAdd: null,
  pitRequired: null,
};

export function currentLapFraction(packet: TelemetryPacket): number {
  const reference = packet.LastLap > 0 ? packet.LastLap : packet.BestLap;
  if (!(reference > 0) || !(packet.CurrentLap > 0)) return 0;
  return Math.min(packet.CurrentLap / reference, 0.99);
}

export function raceLapsRemaining(packet: TelemetryPacket, averageLapSeconds: number | null): Pick<LivePitData, "raceTimeLeftSeconds" | "raceLapsRemaining" | "raceLapsRemainingSource"> {
  const timeLeft = raceTimeLeftSeconds(packet);
  const currentLapSeconds = Number.isFinite(packet.CurrentLap) && packet.CurrentLap > 0 ? packet.CurrentLap : 0;
  const timeLaps = timeLeft != null && averageLapSeconds != null && averageLapSeconds > 0
    ? Math.max(1, Math.ceil((timeLeft + currentLapSeconds) / averageLapSeconds))
    : null;
  const totalLaps = raceTotalLaps(packet);
  const lapLaps = totalLaps != null
    ? packet.gameId === "gt7" && packet.gt7?.raceCompleted ? 0 : Math.max(1, totalLaps - packet.LapNumber + 1)
    : null;
  if (timeLaps == null && lapLaps == null) return { raceTimeLeftSeconds: timeLeft, raceLapsRemaining: null, raceLapsRemainingSource: null };
  if (lapLaps != null && (timeLaps == null || lapLaps <= timeLaps)) return { raceTimeLeftSeconds: timeLeft, raceLapsRemaining: lapLaps, raceLapsRemainingSource: "laps" };
  return { raceTimeLeftSeconds: timeLeft, raceLapsRemaining: timeLaps, raceLapsRemainingSource: "time" };
}

/** Derives fuel-to-finish and stop need from the pit estimates; call after fuel and tyre estimates are final. */
export function applyRaceFinish(pit: LivePitData, packet: TelemetryPacket): void {
  const laps = pit.raceLapsRemaining;
  if (laps == null) {
    pit.fuelToFinish = null;
    pit.fuelToAdd = null;
    pit.pitRequired = null;
    return;
  }
  const lapsToRun = laps - currentLapFraction(packet);
  if (pit.fuelPerLap > 0) {
    pit.fuelToFinish = pit.fuelPerLap * lapsToRun;
    pit.fuelToAdd = Math.max(0, pit.fuelToFinish - packet.Fuel);
  } else {
    pit.fuelToFinish = null;
    pit.fuelToAdd = null;
  }
  const fuelLaps = pit.fuelLapsRemaining;
  const tyreLaps = pit.tireLapsToCritical;
  if (fuelLaps == null && tyreLaps == null) {
    pit.pitRequired = null;
    return;
  }
  pit.pitRequired = (fuelLaps != null && fuelLaps < lapsToRun) || (tyreLaps != null && tyreLaps < lapsToRun);
  if (!pit.pitRequired) {
    pit.pitInLaps = null;
    pit.limitedBy = null;
  }
}
