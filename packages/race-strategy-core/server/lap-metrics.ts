import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { classifyPitCycleLap } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { getPacketTireCompound, getTireCoreTempRange } from "@raceiq/shared/racing/live/tire-thresholds";
import type { FourWheels } from "@raceiq/shared/racing/live/strategy";

export const STRATEGY_ALGORITHM_VERSION = "stint-metrics-v8";
export interface LapMetricContribution {
  fuelUsed: number | null;
  fuelExcludedReason: string | null;
  virtualEnergyUsed?: number | null;
  virtualEnergyExcludedReason?: string | null;
  tireWear: FourWheels<number | null>;
  tireExcludedReasons: FourWheels<string | null>;
  lapTimeSeconds: number | null;
  exclusionReason: string | null;
  measuredFuelUsed: number | null;
  fuelCoverage: "complete" | "partial" | "unavailable";
  thermalState: "cold" | "warm" | "unavailable";
  evidence: { firstTimestampMs: number | null; lastTimestampMs: number | null; samples: number };
}
const channels = ["TireWearFL", "TireWearFR", "TireWearRL", "TireWearRR"] as const;
const wearValid = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
const energyValid = (value: number | undefined): value is number => value !== undefined && Number.isFinite(value) && value >= 0 && value <= 1;
const MIN_THERMAL_FRAMES = 30;
/** Measured core per wheel: Kunos extended core, else a game-provided single carcass value. Never surface temps. */
function coreTemps(packet: TelemetryPacket): FourWheels<number> | null {
  if (packet.acc?.tireCoreTemp?.every(Number.isFinite)) return packet.acc.tireCoreTemp;
  const values = [packet.TireCarcassTempFL, packet.TireCarcassTempFR, packet.TireCarcassTempRL, packet.TireCarcassTempRR];
  return values.every((value): value is number => value != null && Number.isFinite(value)) ? values as FourWheels<number> : null;
}
function thermalState(packets: readonly TelemetryPacket[]): LapMetricContribution["thermalState"] {
  const first = packets[0];
  if (!first) return "unavailable";
  const loaded = packets.flatMap((packet) => {
    const core = coreTemps(packet);
    return core && (packet.Speed ?? 0) > 5 ? [{ packet, core }] : [];
  });
  if (loaded.length < MIN_THERMAL_FRAMES) return "unavailable";
  const meanCore = loaded.reduce((sum, { core }) => sum + core.reduce((a, b) => a + b, 0) / 4, 0) / loaded.length;
  const coldCutoffC = [0, 1, 2, 3].reduce((sum, wheel) =>
    sum + getTireCoreTempRange(first.gameId, getPacketTireCompound(first, wheel)).min, 0) / 4;
  return meanCore < coldCutoffC ? "cold" : "warm";
}

const FUEL_REFILL_THRESHOLD = { L: 0.25, tankFraction: 0.005 } as const;
/** Smallest cumulative fuel rise treated as a refill rather than sensor jitter. */
export function fuelRefillThreshold(fuelUnit: "L" | "tankFraction"): number {
  return FUEL_REFILL_THRESHOLD[fuelUnit];
}

interface LapMetricOptions {
  valid: boolean; lapTimeSeconds: number; fuelUnit: "L" | "tankFraction";
  allowContinuousWear: boolean; serviceBoundary?: boolean; partial?: boolean;
}
interface IntervalTally { measured: number; reliable: number; rise: number; complete: boolean; reason: string | null }
type FuelValidator = (value: number) => boolean;

function initialExclusion(packets: readonly TelemetryPacket[], options: LapMetricOptions): string | null {
  if (packets.length < 2) return "insufficient-endpoints";
  if (!options.valid) return "invalid-lap";
  return classifyPitCycleLap(packets) ?? (options.serviceBoundary ? "service-boundary" : null);
}

function sameIdentity(packet: TelemetryPacket, first: TelemetryPacket): boolean {
  return packet.gameId === first.gameId && packet.carId === first.carId && packet.trackId === first.trackId;
}

function timestampStepContinuous(previous: TelemetryPacket, current: TelemetryPacket): boolean {
  return Number.isFinite(previous.TimestampMS) && Number.isFinite(current.TimestampMS)
    && current.TimestampMS >= previous.TimestampMS && current.TimestampMS - previous.TimestampMS <= 5_000;
}

// Some native detectors retain the next lap's first packet as finish-line context.
// Only that final rollover sample belongs to this completed interval.
function isFinishContext(packets: readonly TelemetryPacket[], index: number, first: TelemetryPacket): boolean {
  const previous = packets[index - 1];
  const current = packets[index];
  return index === packets.length - 1 && previous.LapNumber === first.LapNumber
    && current.LapNumber === first.LapNumber + 1 && current.CurrentLap < previous.CurrentLap;
}

function distanceContinuous(previous: TelemetryPacket, current: TelemetryPacket, first: TelemetryPacket): boolean {
  if (!Number.isFinite(previous.DistanceTraveled) || !Number.isFinite(current.DistanceTraveled)) return false;
  // LMU derives this channel from scoring lap distance, which can correct
  // backward without a recording gap. It is not a monotonic odometer.
  return first.gameId === "lmu" || current.DistanceTraveled + 0.1 >= previous.DistanceTraveled;
}

function isContinuousInterval(packets: readonly TelemetryPacket[], index: number, first: TelemetryPacket): boolean {
  const previous = packets[index - 1];
  const current = packets[index];
  return timestampStepContinuous(previous, current)
    && sameIdentity(previous, first) && sameIdentity(current, first)
    && previous.LapNumber === first.LapNumber
    && (current.LapNumber === first.LapNumber || isFinishContext(packets, index, first))
    && distanceContinuous(previous, current, first);
}

function lmuVirtualEnergy(packet: TelemetryPacket): number | undefined {
  return packet.gameId === "lmu" ? packet.lmu?.virtualEnergy : undefined;
}

function tallyEnergy(tally: IntervalTally, previous: TelemetryPacket, current: TelemetryPacket, continuous: boolean): void {
  const before = lmuVirtualEnergy(previous);
  const after = lmuVirtualEnergy(current);
  let reason: string | null = null;
  if (!energyValid(before) || !energyValid(after)) reason = "virtual-energy-unavailable";
  else if (after > before) reason = "virtual-energy-reset-or-refill";
  else if (!continuous) reason = "discontinuous-interval";
  else {
    tally.measured += before - after;
    tally.reliable++;
    return;
  }
  tally.complete = false;
  tally.reason = reason;
}

function tallyFuel(tally: IntervalTally, previous: TelemetryPacket, current: TelemetryPacket, continuous: boolean, fuelValid: FuelValidator, fuelUnit: LapMetricOptions["fuelUnit"]): void {
  const bothValid = fuelValid(previous.Fuel) && fuelValid(current.Fuel);
  const rising = bothValid && current.Fuel > previous.Fuel;
  if (continuous && bothValid) {
    if (!rising) {
      tally.measured += previous.Fuel - current.Fuel;
      tally.reliable++;
      return;
    }
    tally.rise += current.Fuel - previous.Fuel;
    if (tally.rise < fuelRefillThreshold(fuelUnit)) {
      tally.reliable++;
      return;
    }
  }
  tally.complete = false;
  tally.reason = rising ? "fuel-reset-or-refill" : "fuel-unavailable";
}

function tallyWear(reasons: FourWheels<string | null>, previous: TelemetryPacket, current: TelemetryPacket): void {
  for (let wheel = 0; wheel < 4; wheel++) {
    const before = previous[channels[wheel]];
    const after = current[channels[wheel]];
    if (!wearValid(before) || !wearValid(after)) reasons[wheel] ??= "tire-wear-unavailable";
    else if (after < before) reasons[wheel] ??= "tire-reset-or-replacement";
  }
}

function initialTireReason(first: TelemetryPacket | undefined, wheel: number, allowContinuousWear: boolean): string | null {
  if (!allowContinuousWear) return "unsupported-tire-wear-rate";
  return !first || !wearValid(first[channels[wheel]]) ? "tire-wear-unavailable" : null;
}

function finalTireWear(
  reasons: FourWheels<string | null>, exclusion: string | null,
  first: TelemetryPacket | undefined, last: TelemetryPacket | undefined,
): FourWheels<number | null> {
  const deltas: FourWheels<number | null> = [null, null, null, null];
  for (let wheel = 0; wheel < 4; wheel++) {
    reasons[wheel] = exclusion ?? reasons[wheel];
    if (!reasons[wheel] && first && last) deltas[wheel] = last[channels[wheel]] - first[channels[wheel]];
  }
  return deltas;
}

function virtualEnergyExcludedReason(first: TelemetryPacket | undefined, exclusion: string | null, energy: IntervalTally): string | null {
  if (first?.gameId !== "lmu") return null;
  if (exclusion) return exclusion;
  return energy.complete ? null : energy.reason ?? "virtual-energy-unavailable";
}

function fuelCoverage(fuel: IntervalTally): LapMetricContribution["fuelCoverage"] {
  if (fuel.reliable === 0) return "unavailable";
  return fuel.complete ? "complete" : "partial";
}

function finiteTimestamp(packet: TelemetryPacket | undefined): number | null {
  return packet && Number.isFinite(packet.TimestampMS) ? packet.TimestampMS : null;
}

function fuelUsed(reason: string | null, first: TelemetryPacket | undefined, last: TelemetryPacket | undefined): number | null {
  return !reason && first && last ? first.Fuel - last.Fuel : null;
}

function validLapTime(exclusion: string | null, seconds: number): number | null {
  return !exclusion && Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

const MAX_MISSING_LAP_END_SECONDS = 2;
/** A telemetry gap up to the line leaves a full lap time beside only part of the lap's consumption. */
function missesLapEnd(packets: readonly TelemetryPacket[], lapTimeSeconds: number): boolean {
  const last = packets.findLast((packet) => packet.LapNumber === packets[0].LapNumber);
  return last !== undefined && last.CurrentLap > 0 && lapTimeSeconds - last.CurrentLap > MAX_MISSING_LAP_END_SECONDS;
}

/** A single path for live saved laps and source-backed rebuilds. No historical pseudo-laps. */
export function aggregateLapMetrics(packets: readonly TelemetryPacket[], options: LapMetricOptions): LapMetricContribution {
  const first: TelemetryPacket | undefined = packets[0];
  const last = packets.at(-1);
  const fuelValid: FuelValidator = (value) => Number.isFinite(value) && value >= 0 && (options.fuelUnit === "L" || value <= 1);
  const fuel: IntervalTally = { measured: 0, reliable: 0, rise: 0, complete: packets.length > 1, reason: first && fuelValid(first.Fuel) ? null : "fuel-unavailable" };
  const energy: IntervalTally = { measured: 0, reliable: 0, rise: 0, complete: packets.length > 1, reason: null };
  const tireReasons = [0, 1, 2, 3].map((wheel) => initialTireReason(first, wheel, options.allowContinuousWear)) as FourWheels<string | null>;
  let discontinuous = false;
  for (let index = 1; index < packets.length; index++) {
    const previous = packets[index - 1];
    const current = packets[index];
    const continuous = isContinuousInterval(packets, index, packets[0]);
    if (!continuous) discontinuous = true;
    tallyEnergy(energy, previous, current, continuous);
    tallyFuel(fuel, previous, current, continuous, fuelValid, options.fuelUnit);
    tallyWear(tireReasons, previous, current);
  }
  const exclusion = discontinuous ? "discontinuous-lap" : initialExclusion(packets, options);
  // Track limits do not change consumption, so an invalid lap still measures fuel, energy and wear.
  // A partial recording holds only a fraction of the lap's consumption.
  const resourceExclusion = exclusion === "invalid-lap" && !options.partial && !missesLapEnd(packets, options.lapTimeSeconds) ? null : exclusion;
  const fuelReason = resourceExclusion ?? fuel.reason;
  const tireWear = finalTireWear(tireReasons, resourceExclusion, first, last);
  return {
    fuelUsed: fuelUsed(fuelReason, first, last),
    virtualEnergyUsed: !resourceExclusion && energy.reliable > 0 && energy.complete ? energy.measured : null,
    virtualEnergyExcludedReason: virtualEnergyExcludedReason(first, resourceExclusion, energy),
    fuelExcludedReason: fuelReason, tireWear, tireExcludedReasons: tireReasons,
    lapTimeSeconds: validLapTime(exclusion, options.lapTimeSeconds),
    exclusionReason: exclusion, measuredFuelUsed: fuel.reliable > 0 ? fuel.measured : null,
    fuelCoverage: fuelCoverage(fuel),
    thermalState: thermalState(packets),
    evidence: { firstTimestampMs: finiteTimestamp(first), lastTimestampMs: finiteTimestamp(last), samples: packets.length },
  };
}
