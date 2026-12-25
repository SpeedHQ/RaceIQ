import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { FourWheels } from "@raceiq/shared/racing/live/strategy";
import type { GameAdapter } from "@raceiq/shared/games/types";
import { TELEMETRY_PARSER_VERSIONS, TELEMETRY_RESOLVER_VERSION } from "@raceiq/shared/telemetry/resolver/versions";
import { TELEMETRY_DERIVATION_VERSION } from "@raceiq/telemetry-core/telemetry/derivations/builtins";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { forzaPitTransitionEvidence } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { fuelRefillThreshold } from "./lap-metrics";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import type { StintIdentity } from "./stint-accumulator";

import type { WetnessBucket } from "@raceiq/shared/racing/strategy/race-time-strategy";

export type WeatherCategory = "dry" | "wet";
type WetnessRank = 0 | 1 | 2 | 3;
const wetnessRank: Record<Exclude<WetnessBucket, "unknown">, WetnessRank> = {
  dry: 0, damp: 1, wet: 2, "very-wet": 3,
};

function wettest(buckets: WetnessBucket[]): WetnessBucket {
  let best: Exclude<WetnessBucket, "unknown"> | null = null;
  for (const bucket of buckets) {
    if (bucket === "unknown") continue;
    if (best === null || wetnessRank[bucket] > wetnessRank[best]) best = bucket;
  }
  return best ?? "unknown";
}
function normalizedFraction(value: number): number | null {
  if (!Number.isFinite(value) || value < 0) return null;
  return value > 1 ? Math.min(1, value / 100) : value;
}
function accGripBucket(status: string | undefined): WetnessBucket {
  const value = (status ?? "").trim().toLowerCase();
  if (!value || value === "unknown") return "unknown";
  if (value.includes("flood")) return "very-wet";
  if (value.includes("wet")) return "wet";
  if (value.includes("damp") || value.includes("greasy") || value.includes("slippery")) return "damp";
  if (value.includes("dry") || value.includes("optimum") || value.includes("optimal") || value.includes("fast") || value.includes("green")) return "dry";
  return "unknown";
}
function accWetnessBucket(packet: TelemetryPacket): WetnessBucket {
  if (packet.gameId !== "acc" || !packet.acc) return "unknown";
  const signals: WetnessBucket[] = [accGripBucket(packet.acc.trackGripStatus)];
  const code = packet.acc.rainIntensityCode;
  if (code != null && Number.isFinite(code) && code >= 0) {
    signals.push(code === 0 ? "dry" : code <= 1 ? "damp" : code <= 3 ? "wet" : "very-wet");
  }
  const rain = normalizedFraction(packet.acc.rainIntensity);
  if (rain !== null) {
    signals.push(rain === 0 ? "dry" : rain <= 0.25 ? "damp" : rain <= 0.6 ? "wet" : "very-wet");
  }
  return wettest(signals);
}
function iracingWetnessBucket(packet: TelemetryPacket): WetnessBucket {
  const wetness = packet.iracing?.trackWetness;
  if (wetness == null || !Number.isFinite(wetness)) return "unknown";
  if (wetness <= 0) return "unknown";
  if (wetness <= 2) return "dry";
  if (wetness <= 3) return "damp";
  if (wetness <= 5) return "wet";
  return "very-wet";
}
function f1WetnessBucket(packet: TelemetryPacket): WetnessBucket {
  const weather = packet.f1?.weather;
  if (weather == null || !Number.isFinite(weather) || weather < 0 || weather > 5) return "unknown";
  if (weather <= 2) return "dry";
  const rain = normalizedFraction(packet.f1?.rainPercentage ?? 0) ?? 0;
  if (weather === 3) return rain >= 0.35 ? "wet" : "damp";
  if (weather === 4) return rain >= 0.7 ? "very-wet" : "wet";
  return "very-wet";
}
function lmuWetnessBucket(packet: TelemetryPacket): WetnessBucket {
  if (packet.gameId !== "lmu") return "unknown";
  const rain = packet.lmu?.rainIntensity;
  if (rain == null || !Number.isFinite(rain) || rain < 0 || rain > 1) return "unknown";
  if (rain === 0) return "dry";
  if (rain <= 0.25) return "damp";
  if (rain <= 0.6) return "wet";
  return "very-wet";
}

export function wetnessBucket(packet: TelemetryPacket): WetnessBucket {
  if (packet.f1) return f1WetnessBucket(packet);
  if (packet.gameId === "acc") return accWetnessBucket(packet);
  if (packet.gameId === "iracing") return iracingWetnessBucket(packet);
  if (packet.gameId === "lmu") return lmuWetnessBucket(packet);
  return "unknown";
}
export function weatherCategoryForWetness(bucket: WetnessBucket): WeatherCategory | null {
  if (bucket === "unknown") return null;
  return bucket === "dry" ? "dry" : "wet";
}
export function weatherCategory(packet: TelemetryPacket): WeatherCategory | null {
  if (!packet.f1 && packet.gameId !== "lmu") return null;
  return weatherCategoryForWetness(wetnessBucket(packet));
}

function axleCompounds(packet: TelemetryPacket): [string | null, string | null] {
  if (packet.f1) return [packet.f1.tyreCompound || null, packet.f1.tyreCompound || null];
  if (packet.acc) return [packet.acc.tireCompound || null, packet.acc.tireCompound || null];
  if (packet.lmu) return [packet.lmu.frontTireCompound || null, packet.lmu.rearTireCompound || null];
  return [null, null];
}
function packetCompounds(packet: TelemetryPacket): FourWheels<string | null> {
  const [front, rear] = axleCompounds(packet).map((compound) => compound === "unknown" ? null : compound);
  return [front, front, rear, rear];
}
function finiteOrNull(value: number | undefined): number | null {
  return value != null && Number.isFinite(value) ? value : null;
}
function contextWeather(packet: TelemetryPacket): string | null {
  if (packet.f1) return String(packet.f1.weather);
  return packet.gameId === "lmu" ? weatherCategory(packet) : null;
}
function forzaPerformanceIndex(packet: TelemetryPacket): number | null {
  return packet.gameId === "fm-2023" && Number.isFinite(packet.CarPerformanceIndex) && packet.CarPerformanceIndex > 0 ? packet.CarPerformanceIndex : null;
}

/** Native channel/version identity, not a telemetry-derived setup fingerprint. */
export function strategyContext(packet: TelemetryPacket): Pick<StintIdentity, "gameId" | "carId" | "trackId" | "pi" | "compounds" | "compatibility" | "fuelUnit"> {
  const adapter = getServerGame(packet.gameId);
  const fuelUnit = adapter.telemetry.fuel.packetUnit === "fraction" ? "tankFraction" : "L";
  const semanticVersion = `${packet.gameId}:${TELEMETRY_PARSER_VERSIONS[packet.gameId]}:${TELEMETRY_RESOLVER_VERSION}:${TELEMETRY_DERIVATION_VERSION}`;
  const tireVersion = strategyContinuousWear(adapter) ? `${semanticVersion}:wear-fraction-worn-v1` : null;
  return { gameId: packet.gameId, carId: packet.carId, trackId: packet.trackId,
    pi: forzaPerformanceIndex(packet),
    compounds: packetCompounds(packet), fuelUnit,
    compatibility: { fuelSemanticVersion: `${semanticVersion}:fuel-${fuelUnit}-v1`, tireSemanticVersions: [tireVersion, tireVersion, tireVersion, tireVersion],
      virtualEnergySemanticVersion: packet.gameId === "lmu" ? `${semanticVersion}:virtual-energy-remaining-fraction-v1` : null, setupKey: null,
      conditions: { weather: contextWeather(packet),
        airTemperatureC: finiteOrNull(packet.f1?.airTemperature), trackTemperatureC: finiteOrNull(packet.f1?.trackTemperature) } } };
}
export const StrategyBoundary = { Rewind: 1, Configuration: 2, Tires: 4, Fuel: 8, Pit: 16, Gap: 32, Energy: 64, Weather: 128, Compound: 256, SameService: 512 } as const;
const wearChannels = ["TireWearFL", "TireWearFR", "TireWearRL", "TireWearRR"] as const;
const RESET_BOUNDARIES = StrategyBoundary.Rewind | StrategyBoundary.Gap | StrategyBoundary.Configuration | StrategyBoundary.Weather;
const DEFERRABLE_BOUNDARIES = StrategyBoundary.Tires | StrategyBoundary.Fuel | StrategyBoundary.Energy | StrategyBoundary.Compound;
const SERVICE_BOUNDARIES = StrategyBoundary.Tires | StrategyBoundary.Fuel | StrategyBoundary.Energy;

/** A service boundary inside an already-open stationary service continues that stint instead of splitting it. */
export function strategyBoundarySplits(boundary: number): boolean {
  return boundary !== 0 && !(boundary & StrategyBoundary.SameService);
}

function sourceGap(before: TelemetryPacket, after: TelemetryPacket): boolean {
  return after.TimestampMS - before.TimestampMS > 5_000 || after.LapNumber > before.LapNumber + 1 || after.LapNumber < before.LapNumber;
}
function identityChanged(before: TelemetryPacket, after: TelemetryPacket): boolean {
  return after.gameId !== before.gameId || after.carId !== before.carId || after.trackId !== before.trackId
    || after.gameId === "fm-2023" && after.CarPerformanceIndex !== before.CarPerformanceIndex;
}
function compoundChanged(before: TelemetryPacket, after: TelemetryPacket): boolean {
  return after.f1?.tyreCompound !== before.f1?.tyreCompound || after.acc?.tireCompound !== before.acc?.tireCompound
    || after.lmu?.frontTireCompound !== before.lmu?.frontTireCompound || after.lmu?.rearTireCompound !== before.lmu?.rearTireCompound;
}
function weatherChanged(before: TelemetryPacket, after: TelemetryPacket): boolean {
  const previous = weatherCategory(before);
  const next = weatherCategory(after);
  return previous !== null && next !== null && previous !== next;
}
function tiresReplaced(before: TelemetryPacket, after: TelemetryPacket): boolean {
  return wearChannels.some((wheel) => Number.isFinite(after[wheel]) && after[wheel] >= 0 && before[wheel] >= 0 && before[wheel] - after[wheel] >= 0.005);
}
function lmuEnergy(packet: TelemetryPacket): number | null {
  if (packet.gameId !== "lmu") return null;
  return finiteOrNull(packet.lmu?.virtualEnergy);
}
function energyRefilled(before: TelemetryPacket, after: TelemetryPacket): boolean {
  const previous = lmuEnergy(before);
  const next = lmuEnergy(after);
  return previous !== null && next !== null && next - previous >= 0.005;
}
function energyDropped(before: TelemetryPacket, after: TelemetryPacket): boolean {
  const previous = lmuEnergy(before);
  const next = lmuEnergy(after);
  return previous !== null && next !== null && next < previous;
}
function pitTransition(before: TelemetryPacket, after: TelemetryPacket): boolean {
  const pit = strategyPitState(after);
  const wasPit = strategyPitState(before);
  if (pit != null && wasPit != null && pit !== wasPit) return true;
  return after.gameId === "fm-2023" && after.LapNumber > before.LapNumber && forzaPitTransitionEvidence(before, after).detected;
}
function finiteNonNegative(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}
function resumedDriving(before: TelemetryPacket, after: TelemetryPacket): boolean {
  if (after.LapNumber > before.LapNumber) return true;
  if (Number.isFinite(after.DistanceTraveled) && Number.isFinite(before.DistanceTraveled) && after.DistanceTraveled > before.DistanceTraveled) return true;
  return finiteNonNegative(after.Fuel) && finiteNonNegative(before.Fuel) && after.Fuel < before.Fuel;
}

/** Boundary evidence is shared by live ingestion and offline source-backed rebuilding. */
export function strategyBoundary(before: TelemetryPacket, after: TelemetryPacket): number {
  const flags: [boolean, number][] = [
    [after.TimestampMS < before.TimestampMS, StrategyBoundary.Rewind],
    [sourceGap(before, after), StrategyBoundary.Gap],
    [identityChanged(before, after), StrategyBoundary.Configuration],
    [compoundChanged(before, after), StrategyBoundary.Compound],
    [weatherChanged(before, after), StrategyBoundary.Weather],
    [tiresReplaced(before, after), StrategyBoundary.Tires],
    [energyRefilled(before, after), StrategyBoundary.Energy],
    [pitTransition(before, after), StrategyBoundary.Pit],
  ];
  return flags.reduce((result, [present, flag]) => present ? result | flag : result, 0);
}
export function strategyBoundaryReason(boundary: number): string {
  if (boundary & StrategyBoundary.Rewind) return "timebase-discontinuity";
  if (boundary & StrategyBoundary.Gap) return "source-gap";
  if (boundary & StrategyBoundary.Weather) return "weather-change";
  if (boundary & StrategyBoundary.Configuration) return "configuration-change";
  if (boundary & StrategyBoundary.Tires) return "tire-replacement";
  if (boundary & StrategyBoundary.Fuel) return "refill";
  if (boundary & StrategyBoundary.Pit) return "pit-visit";
  if (boundary & StrategyBoundary.Compound) return "configuration-change";
  return "pit-visit";
}

export interface PitServiceEvidence {
  entryLap: number;
  fuelAdded: number | null;
  tyresChanged: FourWheels<boolean | null>;
  compounds: FourWheels<string | null>;
  energyAdded: number | null;
  stationarySeconds: number;
  penaltySeconds: number | null;
  pitSignal: boolean;
}

function serviceTyresChanged(before: TelemetryPacket, after: TelemetryPacket, beforeCompounds: FourWheels<string | null>, afterCompounds: FourWheels<string | null>): FourWheels<boolean | null> {
  return [0, 1, 2, 3].map((wheel) => {
    const channel = wearChannels[wheel]!;
    const beforeWear = Number.isFinite(before[channel]) && before[channel] >= 0 && before[channel] <= 1 ? before[channel] : null;
    const afterWear = Number.isFinite(after[channel]) && after[channel] >= 0 && after[channel] <= 1 ? after[channel] : null;
    const compoundChanged = beforeCompounds[wheel] != null && afterCompounds[wheel] != null && beforeCompounds[wheel] !== afterCompounds[wheel];
    if (compoundChanged) return true;
    if (beforeWear != null && afterWear != null) {
      if (beforeWear - afterWear >= 0.005) return true;
      if (beforeWear >= 0.005) return false;
    }
    return null;
  }) as FourWheels<boolean | null>;
}

function serviceEnergy(packet: TelemetryPacket): number | null {
  const value = packet.lmu?.virtualEnergy;
  return value != null && Number.isFinite(value) && value >= 0 ? value : null;
}

function serviceFuel(packet: TelemetryPacket): number | null {
  return Number.isFinite(packet.Fuel) && packet.Fuel >= 0 ? packet.Fuel : null;
}

function servicePenalty(packet: TelemetryPacket): number | null {
  const value = packet.acc?.penaltyTime;
  return value != null && Number.isFinite(value) && value > 0 ? value : null;
}

function buildPitService(entryLap: number, before: TelemetryPacket, after: TelemetryPacket, stationarySeconds: number, penaltySeconds: number | null): PitServiceEvidence {
  const beforeContext = strategyContext(before);
  const afterContext = strategyContext(after);
  const fuelBefore = serviceFuel(before);
  const fuelAfter = serviceFuel(after);
  const fuelAdded = fuelBefore != null && fuelAfter != null && fuelAfter - fuelBefore >= fuelRefillThreshold(afterContext.fuelUnit)
    ? fuelAfter - fuelBefore : null;
  const energyBefore = serviceEnergy(before);
  const energyAfter = serviceEnergy(after);
  const energyAdded = energyBefore != null && energyAfter != null && energyAfter - energyBefore >= 0.005
    ? energyAfter - energyBefore : null;
  return {
    entryLap,
    fuelAdded,
    tyresChanged: serviceTyresChanged(before, after, beforeContext.compounds, afterContext.compounds),
    compounds: afterContext.compounds,
    energyAdded,
    stationarySeconds,
    penaltySeconds,
    pitSignal: strategyPitState(before) != null || strategyPitState(after) != null,
  };
}

/** Coalesces refills and defers everything inside one pit-lane visit to its exit frame. */
export class StrategyBoundaryTracker {
  private pending = 0;
  private refueling = false;
  private energyRefilling = false;
  private fuelFloor: number | null = null;
  private servicing = false;
  private visit: { entryLap: number; before: TelemetryPacket; after: TelemetryPacket; stationaryStart: number | null; stationaryEnd: number | null; penalty: number | null } | null = null;
  private completedVisits: PitServiceEvidence[] = [];

  observe(before: TelemetryPacket, after: TelemetryPacket): number {
    const wasPit = strategyPitState(before);
    const pit = strategyPitState(after);
    const signalled = wasPit != null && pit != null;
    const inLane = signalled && (wasPit || pit);
    const exiting = signalled && wasPit && !pit;
    let flags = strategyBoundary(before, after);
    if (signalled) flags &= ~StrategyBoundary.Pit;
    if (this.fuelRaised(before, after)) flags |= StrategyBoundary.Fuel;
    if (energyDropped(before, after)) this.energyRefilling = false;
    this.trackService(before, after, wasPit, pit);
    return inLane ? this.observeLane(flags, exiting) : this.observeTrack(before, after, flags);
  }

  drainVisits(): PitServiceEvidence[] {
    const visits = this.completedVisits;
    this.completedVisits = [];
    return visits;
  }

  private trackService(before: TelemetryPacket, after: TelemetryPacket, wasPit: boolean | undefined, pit: boolean | undefined): void {
    if (wasPit == null || pit == null) return;
    if (!this.visit && pit) {
      this.visit = { entryLap: before.LapNumber, before, after, stationaryStart: null, stationaryEnd: null, penalty: null };
    }
    if (!this.visit) return;
    this.visit.after = after;
    const penalty = servicePenalty(after);
    if (penalty != null && (this.visit.penalty == null || penalty > this.visit.penalty)) this.visit.penalty = penalty;
    if (Number.isFinite(before.Speed) && Number.isFinite(after.Speed) && Math.abs(before.Speed) <= 0.5 && Math.abs(after.Speed) <= 0.5) {
      const timestamp = Number.isFinite(after.TimestampMS) ? after.TimestampMS : null;
      if (timestamp != null) {
        if (this.visit.stationaryStart == null) this.visit.stationaryStart = before.TimestampMS;
        this.visit.stationaryEnd = timestamp;
      }
    }
    if (wasPit && !pit) {
      const stationarySeconds = this.visit.stationaryStart != null && this.visit.stationaryEnd != null
        ? Math.max(0, (this.visit.stationaryEnd - this.visit.stationaryStart) / 1000) : 0;
      this.completedVisits.push(buildPitService(this.visit.entryLap, this.visit.before, after, stationarySeconds, this.visit.penalty));
      this.visit = null;
    }
  }

  private observeLane(flags: number, exiting: boolean): number {
    const immediate = flags & RESET_BOUNDARIES;
    const deferred = flags & DEFERRABLE_BOUNDARIES;
    if (immediate) {
      this.reset();
      return immediate | deferred | (exiting ? StrategyBoundary.Pit : 0);
    }
    this.pending |= deferred;
    if (!exiting) return 0;
    const serviced = this.pending;
    this.pending = 0;
    this.refueling = false;
    this.energyRefilling = false;
    return serviced ? StrategyBoundary.Pit | serviced : 0;
  }

  private observeTrack(before: TelemetryPacket, after: TelemetryPacket, flags: number): number {
    if (resumedDriving(before, after)) {
      this.refueling = false;
      this.servicing = false;
    }
    let coalesced = this.coalesceEnergy(this.coalesceFuel(flags));
    if (coalesced & (RESET_BOUNDARIES | StrategyBoundary.Compound)) {
      this.reset();
      return coalesced;
    }
    if (!(coalesced & SERVICE_BOUNDARIES)) return coalesced;
    // Forza has no pit-lane signal: tire swap and refill land on separate frames of one stop.
    if (this.servicing && !(coalesced & ~SERVICE_BOUNDARIES)) coalesced |= StrategyBoundary.SameService;
    this.servicing = true;
    return coalesced;
  }

  private fuelRaised(before: TelemetryPacket, after: TelemetryPacket): boolean {
    const next = after.Fuel;
    if (!finiteNonNegative(next)) return false;
    const start = finiteNonNegative(before.Fuel) ? before.Fuel : next;
    const floor = Math.min(this.fuelFloor ?? start, start, next);
    const unit = getServerGame(after.gameId).telemetry.fuel.packetUnit === "fraction" ? "tankFraction" : "L";
    if (next - floor < fuelRefillThreshold(unit)) {
      this.fuelFloor = floor;
      return false;
    }
    this.fuelFloor = next;
    return true;
  }

  private coalesceFuel(boundary: number): number {
    if (!(boundary & StrategyBoundary.Fuel)) return boundary;
    if (this.refueling) return boundary & ~StrategyBoundary.Fuel;
    this.refueling = true;
    return boundary;
  }

  private coalesceEnergy(boundary: number): number {
    if (!(boundary & StrategyBoundary.Energy)) return boundary;
    if (this.energyRefilling) return boundary & ~StrategyBoundary.Energy;
    this.energyRefilling = true;
    return boundary;
  }

  reset(): void {
    this.pending = 0;
    this.refueling = false;
    this.energyRefilling = false;
    this.fuelFloor = null;
    this.servicing = false;
    this.visit = null;
  }
}

export function strategyPitState(packet: TelemetryPacket): boolean | undefined {
  if (packet.iracing) return packet.iracing.onPitRoad;
  if (packet.lmu) return packet.lmu.inPits;
  if (packet.acc) return packet.acc.pitStatus == null ? undefined : packet.acc.pitStatus !== "out";
  if (packet.f1) return packet.f1.pitLaneTimerActive == null ? undefined : packet.f1.pitLaneTimerActive === 1;
  return undefined;
}

/** Rates are derived from continuous native wear, never from a pit-only snapshot. */
export function strategyContinuousWear(adapter: GameAdapter): boolean {
  const analysis = resolveAnalysisTelemetry(adapter);
  return analysis.tireWearRate.source !== "unavailable" && analysis.tireHealth.source === "direct" && analysis.tireHealth.freshness === "continuous";
}
