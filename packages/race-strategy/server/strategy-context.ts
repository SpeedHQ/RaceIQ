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

type WeatherCategory = "dry" | "wet";
function f1WeatherCategory(weather: number): WeatherCategory | null {
  if (weather >= 0 && weather <= 2) return "dry";
  return weather >= 3 && weather <= 5 ? "wet" : null;
}
function lmuRainCategory(rain: number | undefined): WeatherCategory | null {
  if (rain == null || !Number.isFinite(rain) || rain < 0 || rain > 1) return null;
  return rain === 0 ? "dry" : "wet";
}
function weatherCategory(packet: TelemetryPacket): WeatherCategory | null {
  const f1 = packet.f1 ? f1WeatherCategory(packet.f1.weather) : null;
  return f1 ?? lmuRainCategory(packet.gameId === "lmu" ? packet.lmu?.rainIntensity : undefined);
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

/** Remember the first outgoing stint until its delayed in-lap closes. Only called for actual splits. */
export function outgoingForSplit<T>(pending: { state: T; lapNumber: number } | null, state: T,
  hasCompletedLap: boolean, boundary: number, previousLap: number, lapNumber: number) {
  if (previousLap !== lapNumber || (boundary & (RESET_BOUNDARIES | StrategyBoundary.Pit))) return null;
  if (pending?.lapNumber === lapNumber) return pending;
  return (boundary & SERVICE_BOUNDARIES) && hasCompletedLap ? { state, lapNumber } : null;
}

function sourceGap(before: TelemetryPacket, after: TelemetryPacket): boolean {
  return after.TimestampMS - before.TimestampMS > 5_000 || after.LapNumber > before.LapNumber + 1 || after.LapNumber < before.LapNumber;
}
// AMS2 qualifying replays can retain only a handful of moving samples per lap.
// Limit this exception to the observed capture pattern. Live gaps always interrupt.
function sparseQualifyingStep(before: TelemetryPacket, after: TelemetryPacket): boolean {
  const elapsed = after.TimestampMS - before.TimestampMS;
  return before.gameId === "ams2" && after.gameId === "ams2"
    && before.ams2?.sessionType === "qualifying" && after.ams2?.sessionType === "qualifying"
    && !!before.sessionUID && before.sessionUID === after.sessionUID
    && elapsed > 5_000 && elapsed <= (before.ams2.inPits || after.ams2.inPits ? 12_000 : 35_000)
    && (after.LapNumber === before.LapNumber || after.LapNumber === before.LapNumber + 1)
    && before.Speed > 0 && after.Speed > 0 && Math.abs(after.DistanceTraveled - before.DistanceTraveled) > 1
    && finiteNonNegative(after.Fuel) && finiteNonNegative(before.Fuel) && after.Fuel <= before.Fuel;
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
/**
 * Measure net travel from the stop, so many small steps count but oscillating sensor noise does not.
 */
const RESUMED_DRIVING_DISTANCE_M = 0.1;
function resumedDriving(before: TelemetryPacket, after: TelemetryPacket, serviceDistance: number | null): boolean {
  if (after.LapNumber > before.LapNumber) return true;
  if (serviceDistance !== null && Number.isFinite(after.DistanceTraveled)
    && after.DistanceTraveled - serviceDistance > RESUMED_DRIVING_DISTANCE_M) return true;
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

/** Coalesces refills and defers everything inside one pit-lane visit to its exit frame. */
export class StrategyBoundaryTracker {
  private readonly mode: "live" | "replay";
  private previousInterval = 0;
  constructor(mode: "live" | "replay" = "live") { this.mode = mode; }
  private pending = 0;
  private refueling = false;
  private energyRefilling = false;
  private fuelFloor: number | null = null;
  private servicing = false;
  private serviceDistance: number | null = null;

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
    const boundary = inLane ? this.observeLane(flags, exiting) : this.observeTrack(before, after, flags);
    this.previousInterval = after.TimestampMS - before.TimestampMS;
    return boundary;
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
    const result = StrategyBoundary.Pit | this.pending;
    this.pending = 0;
    this.refueling = false;
    this.energyRefilling = false;
    return result;
  }

  private observeTrack(before: TelemetryPacket, after: TelemetryPacket, flags: number): number {
    if (resumedDriving(before, after, this.serviceDistance)) {
      this.serviceDistance = null;
      this.refueling = false;
      this.servicing = false;
    }
    // Evaluate discontinuities before coalescing so a prior refill cannot hide a new one across a gap.
    if (flags & (RESET_BOUNDARIES | StrategyBoundary.Compound)) {
      // An isolated dropout at normal telemetry cadence is still a discontinuity.
      const sparse = flags === StrategyBoundary.Gap && this.mode === "replay"
        && this.previousInterval >= 250 && sparseQualifyingStep(before, after);
      this.reset();
      return sparse ? 0 : flags;
    }
    let coalesced = this.coalesceEnergy(this.coalesceFuel(flags));
    if (!(coalesced & SERVICE_BOUNDARIES)) return coalesced;
    // Forza has no pit-lane signal: tire swap and refill land on separate frames of one stop.
    if (this.servicing && !(coalesced & ~SERVICE_BOUNDARIES)) coalesced |= StrategyBoundary.SameService;
    if (!this.servicing && Number.isFinite(after.DistanceTraveled)) this.serviceDistance = after.DistanceTraveled;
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
    this.previousInterval = 0;
    this.pending = 0;
    this.refueling = false;
    this.energyRefilling = false;
    this.fuelFloor = null;
    this.servicing = false;
    this.serviceDistance = null;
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
