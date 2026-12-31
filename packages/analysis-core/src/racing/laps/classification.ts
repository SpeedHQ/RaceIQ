import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { PitCycleReason } from "./pit-cycle";

/** A native pit entry plus an impossible world-position jump identifies an ACC reset. */
function isAccPitReset(before: TelemetryPacket, after: TelemetryPacket): boolean {
  if (before.gameId !== "acc" || after.gameId !== "acc" || before.acc?.pitStatus !== "out"
    || (after.acc?.pitStatus !== "pit_lane" && after.acc?.pitStatus !== "in_pit")) return false;
  // Older captures may decode adjacent frames with the same wall-clock timestamp.
  // Native lap time supplies elapsed time only when both frames belong to the same lap.
  const elapsed = before.TimestampMS === after.TimestampMS && before.LapNumber === after.LapNumber
    ? after.CurrentLap - before.CurrentLap
    : (after.TimestampMS - before.TimestampMS) / 1_000;
  // Long capture gaps, clock resets, and unavailable coordinates cannot prove a teleport.
  if (!(elapsed > 0 && elapsed <= 1)
    || !Number.isFinite(before.PositionX) || !Number.isFinite(before.PositionY) || !Number.isFinite(before.PositionZ)
    || !Number.isFinite(after.PositionX) || !Number.isFinite(after.PositionY) || !Number.isFinite(after.PositionZ)
    || !Number.isFinite(before.Speed) || !Number.isFinite(after.Speed)
    || before.Speed < 0 || after.Speed < 0
    || (before.PositionX === 0 && before.PositionY === 0 && before.PositionZ === 0)
    || (after.PositionX === 0 && after.PositionY === 0 && after.PositionZ === 0)) return false;
  const dx = after.PositionX - before.PositionX;
  const dy = after.PositionY - before.PositionY;
  const dz = after.PositionZ - before.PositionZ;
  // Speed is m/s. Allow 25 m of sampling/acceleration slack and require a substantial jump.
  const plausibleDistance = Math.max(50, Math.max(before.Speed, after.Speed) * elapsed + 25);
  return dx * dx + dy * dy + dz * dz > plausibleDistance * plausibleDistance;
}

function isWithinLap(time: number | undefined, lapStart: number | undefined, lapEnd: number | undefined): boolean {
  return time !== undefined && lapStart !== undefined && lapEnd !== undefined && time >= lapStart && time <= lapEnd;
}

function showsRaceStart(packet: TelemetryPacket, lapStart: number | undefined, lapEnd: number | undefined): boolean {
  const raceStartAt = packet.f1?.raceStartAt;
  if (raceStartAt === undefined) return false;
  // F1 can emit LGOT before the first telemetry sample; native lap 1 ties that
  // confirmed start event to this lap without leaking it into later laps.
  return isWithinLap(raceStartAt, lapStart, lapEnd)
    || (packet.gameId === "f1-2025" && packet.LapNumber === 1 && packet.CurrentRaceTime >= raceStartAt);
}

function isKunosGame(gameId: GameId): boolean {
  return gameId === "acc" || gameId === "ac-evo";
}

function hasFreshVehicleFlag(packet: TelemetryPacket, lapStart: number | undefined, lapEnd: number | undefined): boolean {
  return isWithinLap(packet.f1?.vehicleFIAFlagsUpdatedAt, lapStart, lapEnd);
}

function hasFreshSafetyCarStatus(packet: TelemetryPacket, lapStart: number | undefined, lapEnd: number | undefined): boolean {
  return isWithinLap(packet.f1?.safetyCarStatusUpdatedAt, lapStart, lapEnd);
}

function isSafetyCarDeployed(status: number | undefined): boolean {
  return status === 1 || status === 2;
}

function showsCaution(packet: TelemetryPacket, lapStart: number | undefined, lapEnd: number | undefined): boolean {
  if (isKunosGame(packet.gameId) && packet.acc?.flagStatus === "yellow") return true;
  if (packet.f1?.vehicleFIAFlags === 3 && hasFreshVehicleFlag(packet, lapStart, lapEnd)) return true;
  return isSafetyCarDeployed(packet.f1?.safetyCarStatus) && hasFreshSafetyCarStatus(packet, lapStart, lapEnd);
}

/** False while flags or safety-car state are unknown, and during a formation lap. */
function hasKnownF1State(packet: TelemetryPacket): boolean {
  const f1 = packet.f1;
  return !!f1 && f1.vehicleFIAFlags !== undefined && f1.vehicleFIAFlags !== -1
    && f1.safetyCarStatus !== undefined && f1.safetyCarStatus !== 3;
}

function hasGreenAccState(packet: TelemetryPacket): boolean {
  const acc = packet.acc;
  return acc?.pitStatus === "out" && acc.flagStatus !== undefined && acc.flagStatus !== "yellow";
}

const PIT_CATEGORIES: Readonly<Record<PitCycleReason, LapClassification>> = {
  "pit lap": "pit_lap",
  inlap: "in_lap",
  outlap: "out_lap",
};

// These sources do not provide the complete start/caution signals required of F1 and Kunos laps.
// A quality-valid lap without detected non-pace evidence remains ordinary pace.
const GAMES_WITHOUT_CAUTION_SIGNALS: readonly GameId[] = ["fm-2023", "iracing", "lmu", "ams2", "gt7", "raceroom"];

function isF1RunningSession(first: TelemetryPacket): boolean {
  const sessionType = first.f1?.sessionType;
  if (sessionType !== undefined && sessionType !== "unknown" && !sessionType.startsWith("race")) return true;
  return first.f1?.raceStartAt !== undefined && first.CurrentRaceTime !== undefined && first.f1.raceStartAt < first.CurrentRaceTime;
}

function isKunosNonRaceSession(first: TelemetryPacket): boolean {
  const sessionType = first.gameId === "ac-evo" ? first.acc?.acEvo?.sessionType : first.acc?.sessionType;
  return sessionType !== undefined && sessionType !== "unknown" && sessionType !== "race";
}

/** AC Evo gives no start signal, so the first lap of a race stands for it. */
function isAcEvoRaceStartLap(first: TelemetryPacket | undefined): boolean {
  return first?.gameId === "ac-evo" && first.acc?.acEvo?.sessionType === "race" && first.LapNumber === 1;
}

function nonPaceCategory(gridStart: boolean, reset: boolean, pitReason: PitCycleReason | null, caution: boolean): LapClassification | null {
  if (gridStart) return "grid_start";
  if (reset) return "reset";
  if (pitReason) return PIT_CATEGORIES[pitReason];
  return caution ? "caution" : null;
}

function isPaceLap(first: TelemetryPacket, clearF1Lap: boolean, clearAccLap: boolean): boolean {
  if (first.gameId === "f1-2025") return clearF1Lap && isF1RunningSession(first);
  if (isKunosGame(first.gameId)) return clearAccLap && isKunosNonRaceSession(first);
  return GAMES_WITHOUT_CAUTION_SIGNALS.includes(first.gameId);
}

/** Resolve non-pace categories from native evidence, then apply each game's pace policy. */
export function classifyLapCategory(
  packets: readonly TelemetryPacket[],
  pitReason: PitCycleReason | null,
  boundaryPacket?: TelemetryPacket,
  qualityValid = false,
): LapClassification | null {
  const first = packets[0];
  let gridStart = isAcEvoRaceStartLap(first);
  let caution = false;
  let reset = false;
  let freshVehicleFlag = false;
  let freshSafetyCarStatus = false;
  let knownF1State = true;
  let greenAccState = true;
  const lapStart = first?.CurrentRaceTime;
  const lapEnd = packets.at(-1)?.CurrentRaceTime;
  for (let index = 0; index < packets.length; index++) {
    const packet = packets[index]!;
    gridStart ||= showsRaceStart(packet, lapStart, lapEnd);
    freshVehicleFlag ||= hasFreshVehicleFlag(packet, lapStart, lapEnd);
    freshSafetyCarStatus ||= hasFreshSafetyCarStatus(packet, lapStart, lapEnd);
    knownF1State &&= hasKnownF1State(packet);
    if (packet === boundaryPacket) continue;
    reset ||= index > 0 && isAccPitReset(packets[index - 1]!, packet);
    caution ||= showsCaution(packet, lapStart, lapEnd);
    greenAccState &&= hasGreenAccState(packet);
  }
  const category = nonPaceCategory(gridStart, reset, pitReason, caution);
  if (category || !qualityValid || !first) return category;
  const clearF1Lap = freshVehicleFlag && freshSafetyCarStatus && knownF1State;
  return isPaceLap(first, clearF1Lap, greenAccState) ? "pace" : null;
}
