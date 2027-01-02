import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { getFuelAmount, getFuelDisplaySemantic, type FuelDisplay } from "@raceiq/shared/games/telemetry";
import { getF1ErsDeployModeName, type F1ErsDeployModeName } from "@raceiq/shared/telemetry/f1-2025";
import { convertSpeed, speedLabel } from "@raceiq/frontend-pure/speed";
import { formatGear } from "@raceiq/frontend-pure/gear";
import { indexTelemetrySchema, readIndexedValue } from "@raceiq/frontend-pure/live-telemetry-view";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { carDamageFromView, hasDamageReading, type CarDamage } from "@raceiq/frontend-pure/car-damage";
import { hasSemantic } from "./overlay-widgets/timing-common";
import { FUEL_WIDGET_SEMANTICS, RACE_ORDER_WIDGET_SEMANTICS, TIRES_WIDGET_SEMANTICS } from "../../contracts/overlay-widget-semantics";
import type { OverlayConfig } from "./streaming-config";

export interface OverlayCompetitor {
  sourceIndex: number;
  position: number;
  name?: string;
  gapToLeaderS?: number;
  isPlayer: boolean;
}
export const OVERLAY_CORNERS = ["fl", "fr", "rl", "rr"] as const;
export type OverlayCorner = (typeof OVERLAY_CORNERS)[number];
type OverlayPressureUnit = "kPa" | "psi";
export interface OverlayPressure { value: number; unit: OverlayPressureUnit }
/** Each temperature band is its own channel; none stands in for another. */
interface TireSurfaceProfile { inner: number; middle: number; outer: number }

interface OverlayWheel {
  /** Representative surface temperature. */
  tempC?: number;
  surfaceProfileC?: TireSurfaceProfile;
  coreTempC?: number;
  /** Single carcass temperature when the game reports no left/middle/right split. */
  carcassTempC?: number;
  carcassBandsC?: readonly [number, number, number];
  healthPct?: number;
  pressure?: OverlayPressure;
  brakeTempC?: number;
}
interface OverlayTires {
  wheels: Readonly<Record<OverlayCorner, OverlayWheel>>;
  thresholdsC?: { cold: number; warm: number; hot: number };
  /** Set when tire health is a pit-stop reading instead of a live one. */
  lastPitUnchangedForMs?: number;
}
type OverlayDataAvailability = "available" | "unsupported" | "waiting";
const MAX_SECTOR_COLUMNS = 8;
interface OverlaySectors {
  count: number;
  /** Zero-based index of the sector being driven. */
  current: number;
  currentTimes: readonly (number | undefined)[];
  lastTimes: readonly (number | undefined)[];
  bestTimes: readonly (number | undefined)[];
  /** Lap totals from the same sector context as the splits. */
  lastLapS?: number;
  bestLapS?: number;
}
interface OverlayFuel extends FuelDisplay {
  /** Tank capacity in litres; only when the capacity channel declares litres. */
  capacityL?: number;
  perLap?: number;
  lapsRemaining?: number;
  pitInLaps?: number;
  limitedBy?: "fuel" | "tires";
}
interface OverlayErs {
  format2026: boolean;
  storePct?: number;
  storeJ?: number;
  mode?: F1ErsDeployModeName;
  deployedJ?: number;
  harvestedJ?: number;
  drsActive?: boolean;
  drsAvailable?: boolean;
}
interface OverlayWeather {
  airTempC?: number;
  trackTempC?: number;
  rainPct?: number;
  /** F1 25 weather enumeration; other games use their own codes and are not labelled. */
  f1Kind?: number;
}
export interface OverlayData {
  status: "live" | "waiting" | "disconnected" | "stale";
  simulator?: GameId;
  damage?: CarDamage;
  distanceDrivenM?: number;
  damageDataStatus: OverlayDataAvailability;
  sectorsDataStatus: OverlayDataAvailability;
  tiresDataStatus: OverlayDataAvailability;
  fuelDataStatus: OverlayDataAvailability;
  speed?: number;
  speedUnit: "km/h" | "mph";
  gear?: string;
  rpm?: number;
  rpmFraction?: number;
  throttlePct?: number;
  brakePct?: number;
  /** −100 full left lock … +100 full right lock, from the game adapter steering centre and range. */
  steerPct?: number;
  clutchPct?: number;
  inputFrame?: { streamId: string; sessionId: number | null; sequence: number };
  lapNumber?: number;
  totalLaps?: number;
  currentLapS?: number;
  lastLapS?: number;
  bestLapS?: number;
  estimatedLapS?: number;
  racePosition?: number;
  deltaToBestS?: number;
  sectors?: OverlaySectors;
  tires?: OverlayTires;
  fuel?: OverlayFuel;
  gLat?: number;
  gLon?: number;
  weather: OverlayWeather;
  ers?: OverlayErs;
  hybrid?: OverlayHybrid;
  electronics?: OverlayElectronics;
  standings: readonly OverlayCompetitor[];
  raceDataStatus: "available" | "unsupported" | "waiting";
}
const STANDARD_GRAVITY = 9.81;
const F1_ERS_MAX_ENERGY_J = 4_000_000;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const positive = (value: unknown): number | undefined => finite(value) && value > 0 ? value : undefined;
const nonNegative = (value: unknown): number | undefined => finite(value) && value >= 0 ? value : undefined;
const positiveInteger = (value: unknown): value is number => finite(value) && Number.isInteger(value) && value > 0;
const empty = (status: OverlayData["status"], config: OverlayConfig, raceDataStatus: OverlayData["raceDataStatus"] = "waiting"): OverlayData => ({
  status,
  speedUnit: speedLabel(config.unit === "metric" ? "kmh" : "mph") as "km/h" | "mph",
  standings: [], raceDataStatus, damageDataStatus: "waiting",
  sectorsDataStatus: "waiting", tiresDataStatus: "waiting", fuelDataStatus: "waiting", weather: {},
});

/** No sector context yet is "waiting"; a sector count the overlay cannot lay out is "unsupported". */
function sectorsAvailability(sectors: LiveTelemetryFrameMessageV1["context"]["sectors"]): OverlayDataAvailability {
  if (!sectors) return "waiting";
  return positiveInteger(sectors.sectorCount) && sectors.sectorCount <= MAX_SECTOR_COLUMNS ? "available" : "unsupported";
}

function projectSectors(sectors: LiveTelemetryFrameMessageV1["context"]["sectors"]): OverlaySectors | undefined {
  if (!sectors || sectorsAvailability(sectors) !== "available") return undefined;
  const count = sectors.sectorCount;
  const times = (values: readonly number[] | undefined) => Array.from({ length: count }, (_, index) => positive(values?.[index]));
  const current = Number.isInteger(sectors.currentSector) && sectors.currentSector >= 0 && sectors.currentSector < count ? sectors.currentSector : 0;
  return { count, current, currentTimes: times(sectors.currentTimes), lastTimes: times(sectors.lastTimes), bestTimes: times(sectors.bestTimes), lastLapS: positive(sectors.lastLapTime), bestLapS: positive(sectors.bestLapTime) };
}

export const KPA_PER_PSI = 6.894757293168361;
const KPA_PER_BAR = 100;

/** Converts a pressure from its declared unit; undefined for an unrecognised unit. */
export function convertPressure(value: number, from: string | null | undefined, to: OverlayPressureUnit): number | undefined {
  const declared = from?.trim();
  if (declared === to) return value;
  const kpa = declared === "psi" ? value * KPA_PER_PSI
    : declared === "kPa" ? value
      : declared === "bar" ? value * KPA_PER_BAR
        : undefined;
  if (kpa === undefined) return undefined;
  return to === "kPa" ? kpa : kpa / KPA_PER_PSI;
}

function projectCarcassBands(carcass: { left?: number; middle?: number; right?: number } | undefined): [number, number, number] | undefined {
  if (!carcass || !finite(carcass.left) || !finite(carcass.middle) || !finite(carcass.right)) return undefined;
  return [carcass.left, carcass.middle, carcass.right];
}

function projectSurfaceProfile(surface: { inner?: number; middle?: number; outer?: number } | undefined): TireSurfaceProfile | undefined {
  if (!surface || !finite(surface.inner) || !finite(surface.middle) || !finite(surface.outer)) return undefined;
  return { inner: surface.inner, middle: surface.middle, outer: surface.outer };
}

function projectPressure(raw: number | undefined, pressureUnit: string | null | undefined, target: OverlayPressureUnit): OverlayWheel["pressure"] {
  const value = raw === undefined ? undefined : convertPressure(raw, pressureUnit, target);
  return value === undefined ? undefined : { value, unit: target };
}

function projectWheel(view: LiveTelemetryView, corner: OverlayCorner, pressureUnit: string | null | undefined, target: OverlayPressureUnit): OverlayWheel {
  const tires = view.tires;
  const wear = view.lastPitTires ? view.lastPitTires.wear?.wheels[corner] : tires.wear?.[corner];
  return {
    tempC: tires.surfaceTemperatureC?.[corner].representative,
    surfaceProfileC: projectSurfaceProfile(tires.surfaceTemperatureC?.[corner]),
    coreTempC: tires.coreTemperatureC?.[corner],
    carcassTempC: tires.carcassAverageTemperatureC?.[corner],
    carcassBandsC: projectCarcassBands(tires.carcassTemperatureC?.[corner]),
    healthPct: finite(wear) ? Math.max(0, Math.min(100, (1 - wear) * 100)) : undefined,
    pressure: projectPressure(positive(tires.pressurePsi?.[corner]), pressureUnit, target),
    brakeTempC: finite(tires.brakeTemperatureC?.[corner]) ? tires.brakeTemperatureC[corner] : undefined,
  };
}

function projectTires(view: LiveTelemetryView, pressureUnit: string | null | undefined, unit: OverlayConfig["unit"]): OverlayTires | undefined {
  const target: OverlayPressureUnit = unit === "metric" ? "kPa" : "psi";
  const wheels = Object.fromEntries(OVERLAY_CORNERS.map((corner) => [corner, projectWheel(view, corner, pressureUnit, target)])) as Record<OverlayCorner, OverlayWheel>;
  const hasData = OVERLAY_CORNERS.some((corner) => Object.values(wheels[corner]).some((value) => value !== undefined));
  if (!hasData) return undefined;
  return { wheels, thresholdsC: tryGetGame(view.simulator)?.tireTempThresholds, lastPitUnchangedForMs: view.lastPitTires?.wear?.unchangedForMs };
}

function projectFuel(view: LiveTelemetryView, pit: LiveTelemetryFrameMessageV1["context"]["pit"], capacityUnit: string | null | undefined): OverlayFuel | undefined {
  const spec = tryGetGame(view.simulator)?.telemetry.fuel;
  const amount = nonNegative(view.fuel.amount);
  if (!spec || amount === undefined) return undefined;
  const capacity = positive(view.fuel.capacity);
  const display: OverlayFuel = { ...getFuelDisplaySemantic(amount, capacity, spec), capacityL: capacityUnit?.trim() === "L" ? capacity : undefined };
  if (!pit) return display;
  const perLap = positive(pit.fuelPerLap);
  return {
    ...display,
    perLap: perLap === undefined ? undefined : getFuelAmount(perLap, spec).amount,
    lapsRemaining: nonNegative(pit.fuelLapsRemaining),
    pitInLaps: nonNegative(pit.pitInLaps),
    limitedBy: pit.limitedBy ?? undefined,
  };
}

function projectSteer(view: LiveTelemetryView): number | undefined {
  const steer = view.inputs.steer;
  const adapter = tryGetGame(view.simulator);
  if (!finite(steer) || !adapter || !(adapter.steeringRange > 0)) return undefined;
  return Math.max(-100, Math.min(100, (steer - adapter.steeringCenter) / adapter.steeringRange * 100));
}

interface OverlayElectronics {
  tcLevel?: number;
  tcCut?: number;
  absLevel?: number;
  tcActive?: boolean;
  absActive?: boolean;
  drsActive?: boolean;
  drsAvailable?: boolean;
  batteryPct?: number;
}

export type EnergyFlow = "deploying" | "harvesting";

interface OverlayHybrid {
  /** Absent while the battery neither charges nor drains. */
  flow?: EnergyFlow;
  batteryPct?: number;
  virtualEnergyPct?: number;
}

function fractionToPercent(value: number | undefined): number | undefined {
  return finite(value) && value >= 0 && value <= 1 ? value * 100 : undefined;
}

const LMU_MOTOR_FLOW: Partial<Record<number, EnergyFlow>> = { 2: "deploying", 3: "harvesting" };

function projectHybrid(view: LiveTelemetryView): OverlayHybrid | undefined {
  if (view.simulator !== "lmu") return undefined;
  // LMU reports motor state 0 for cars without a hybrid system; their charge reads as an empty battery.
  const hasMotor = view.hybrid.motorState !== 0;
  const flow = view.hybrid.motorState === undefined ? undefined : LMU_MOTOR_FLOW[view.hybrid.motorState];
  const projected: OverlayHybrid = {
    batteryPct: hasMotor ? fractionToPercent(view.fuel.batteryChargeFraction) : undefined,
    virtualEnergyPct: fractionToPercent(view.fuel.virtualEnergyFraction),
    ...(flow && { flow }),
  };
  return Object.values(projected).some((value) => value !== undefined) ? projected : undefined;
}

function projectElectronics(view: LiveTelemetryView): OverlayElectronics | undefined {
  const e = view.electronics;
  const projected: OverlayElectronics = {
    tcLevel: finite(e?.tcLevel) ? e.tcLevel : undefined,
    tcCut: finite(e?.tcCut) ? e.tcCut : finite(e?.tcCutLevel) ? e.tcCutLevel : undefined,
    absLevel: finite(e?.absLevel) ? e.absLevel : undefined,
    tcActive: e?.tcActive ?? (finite(e?.tcIntervention) ? e.tcIntervention > 0 : undefined),
    absActive: e?.absActive ?? (finite(e?.absIntervention) ? e.absIntervention > 0 : undefined),
    drsActive: view.aero.drsActive,
    drsAvailable: view.aero.drsAvailable,
    // The ERS widget shows it for LMU.
    batteryPct: view.simulator === "lmu" ? undefined : fractionToPercent(view.fuel.batteryChargeFraction),
  };
  return Object.values(projected).some((value) => value !== undefined) ? projected : undefined;
}

function projectErs(view: LiveTelemetryView, wireFormat: unknown): OverlayErs | undefined {
  if (view.simulator !== "f1-2025") return undefined;
  const format = finite(wireFormat) ? wireFormat : undefined;
  const format2026 = format === 2026;
  const storeJ = finite(view.ers.storeJ) && view.ers.storeJ >= 0 ? view.ers.storeJ : undefined;
  return {
    format2026,
    storeJ,
    storePct: format2026 || storeJ === undefined ? undefined : Math.min(100, storeJ / F1_ERS_MAX_ENERGY_J * 100),
    mode: getF1ErsDeployModeName(view.ers.deployMode, format),
    deployedJ: finite(view.ers.deployedThisLapJ) ? view.ers.deployedThisLapJ : undefined,
    harvestedJ: finite(view.ers.harvestedThisLapJ) ? view.ers.harvestedThisLapJ : undefined,
    drsActive: view.aero.drsActive,
    drsAvailable: view.aero.drsAvailable,
  };
}

const PEDAL_PERCENT_BY_UNIT: Record<string, (value: number) => number> = {
  "0–255": (value) => value / 255 * 100,
  "0-255": (value) => value / 255 * 100,
  "%": (value) => value,
  ratio: (value) => value * 100,
};

function projectPedal(schema: LiveTelemetrySchemaMessageV1, semanticId: string, value: number | undefined): number | undefined {
  if (!finite(value)) return undefined;
  const unit = schema.definitions.find((item) => item.semanticId === semanticId)?.unit?.trim();
  const toPercent = unit !== undefined && Object.hasOwn(PEDAL_PERCENT_BY_UNIT, unit) ? PEDAL_PERCENT_BY_UNIT[unit] : undefined;
  return toPercent ? Math.max(0, Math.min(100, toPercent(value))) : undefined;
}

function projectWeather(view: LiveTelemetryView): OverlayData["weather"] {
  const weather = view.weather;
  return {
    airTempC: finite(weather.airTemperatureC) ? weather.airTemperatureC : undefined,
    trackTempC: finite(weather.trackTemperatureC) ? weather.trackTemperatureC : undefined,
    rainPct: finite(weather.rainPercent) && weather.rainPercent >= 0 ? Math.min(100, weather.rainPercent) : undefined,
    f1Kind: view.simulator === "f1-2025" && finite(weather.kind) && Number.isInteger(weather.kind) && weather.kind >= 0 ? weather.kind : undefined,
  };
}

function projectRace(schema: LiveTelemetrySchemaMessageV1, view: LiveTelemetryView, racePosition: number | undefined): Pick<OverlayData, "standings" | "raceDataStatus"> {
  if (!RACE_ORDER_WIDGET_SEMANTICS.some((id) => hasSemantic(schema, id))) return { standings: [], raceDataStatus: "unsupported" };
  const candidates = view.competitors.flatMap((competitor, sourceIndex) => positiveInteger(competitor.position)
    ? [{ sourceIndex, position: competitor.position, name: typeof competitor.name === "string" ? competitor.name : undefined, gapToLeaderS: finite(competitor.gapToLeaderS) ? competitor.gapToLeaderS : undefined, isPlayer: competitor.position === racePosition }]
    : []);
  const counts: Record<number, number> = {};
  for (const row of candidates) counts[row.position] = (counts[row.position] ?? 0) + 1;
  const standings: OverlayCompetitor[] = candidates.filter((row) => counts[row.position] === 1).sort((a, b) => a.position - b.position);
  return { standings, raceDataStatus: standings.length ? "available" : "waiting" };
}

function resolveOverlaySource(
  schema: LiveTelemetrySchemaMessageV1 | null,
  frame: LiveTelemetryFrameMessageV1 | null,
  view: LiveTelemetryView | null,
): { schema: LiveTelemetrySchemaMessageV1; frame: LiveTelemetryFrameMessageV1; view: LiveTelemetryView } | null {
  if (!schema || !frame || !view) return null;
  if (schema.schemaId !== frame.schemaId || view.streamId !== frame.streamId || view.sessionId !== frame.sessionId || view.sequence !== frame.sequence) return null;
  return { schema, frame, view };
}

function overlayTiresStatus(schema: LiveTelemetrySchemaMessageV1, tires: OverlayData["tires"]): "available" | "waiting" | "unsupported" {
  if (!TIRES_WIDGET_SEMANTICS.some((id) => hasSemantic(schema, id))) return "unsupported";
  return tires ? "available" : "waiting";
}

function overlayFuelStatus(schema: LiveTelemetrySchemaMessageV1, view: LiveTelemetryView, fuel: OverlayData["fuel"]): "available" | "waiting" | "unsupported" {
  if (!tryGetGame(view.simulator)?.telemetry.fuel) return "unsupported";
  if (!FUEL_WIDGET_SEMANTICS.some((id) => hasSemantic(schema, id))) return "unsupported";
  return fuel ? "available" : "waiting";
}

function overlaySpeed(view: LiveTelemetryView, unit: OverlayConfig["unit"]): { speed: number | undefined; speedUnit: "km/h" | "mph" } {
  const speedUnit = speedLabel(unit === "metric" ? "kmh" : "mph") as "km/h" | "mph";
  if (!finite(view.motion.speedMps)) return { speed: undefined, speedUnit };
  return { speed: Math.round(convertSpeed(view.motion.speedMps, unit === "metric" ? "kmh" : "mph")), speedUnit };
}

function overlayRpm(view: LiveTelemetryView): { rpm: number | undefined; rpmFraction: number | undefined } {
  if (!finite(view.engine.rpm)) return { rpm: undefined, rpmFraction: undefined };
  const maxRpm = view.engine.maxRpm;
  const rpmFraction = finite(maxRpm) && maxRpm > 0 ? Math.max(0, Math.min(1, view.engine.rpm / maxRpm)) : undefined;
  return { rpm: view.engine.rpm, rpmFraction };
}

function overlaySectorFields(frame: LiveTelemetryFrameMessageV1): { sectors: LiveTelemetryFrameMessageV1["context"]["sectors"]; estimatedLapS: number | undefined; deltaToBestS: number | undefined } {
  const sectors = frame.context.sectors;
  const hasProjectionReference = sectors !== undefined && finite(sectors.estimatedLap) && sectors.estimatedLap > 0 && finite(sectors.bestLapTime) && sectors.bestLapTime > 0;
  if (!hasProjectionReference) return { sectors, estimatedLapS: undefined, deltaToBestS: undefined };
  const deltaToBestS = finite(sectors.deltaToBest) ? sectors.deltaToBest : undefined;
  return { sectors, estimatedLapS: sectors.estimatedLap, deltaToBestS };
}

function overlayGForce(value: number | undefined): number | undefined {
  return finite(value) ? -value / STANDARD_GRAVITY : undefined;
}

export function projectOverlayData(
  schema: LiveTelemetrySchemaMessageV1 | null,
  frame: LiveTelemetryFrameMessageV1 | null,
  view: LiveTelemetryView | null,
  connected: boolean,
  ageMs: number,
  config: OverlayConfig,
): OverlayData {
  if (!connected) return empty("disconnected", config);
  const source = resolveOverlaySource(schema, frame, view);
  if (!source) return empty("waiting", config);
  if (ageMs > 2000) return empty("stale", config);
  const activeSchema = source.schema;
  const activeFrame = source.frame;
  const activeView = source.view;
  const indexed = indexTelemetrySchema(activeSchema);
  const damage = carDamageFromView(activeView);
  const damageDataStatus: OverlayData["damageDataStatus"] = !damage ? "unsupported" : hasDamageReading(damage) ? "available" : "waiting";
  const { speed, speedUnit } = overlaySpeed(activeView, config.unit);
  const gear = formatGear(activeView.inputs.gear);
  const { rpm, rpmFraction } = overlayRpm(activeView);
  const pedal = (semanticId: string, value: number | undefined) => projectPedal(activeSchema, semanticId, value);
  const racePosition = positiveInteger(activeView.timing.racePosition) ? activeView.timing.racePosition : undefined;
  const { sectors, estimatedLapS, deltaToBestS } = overlaySectorFields(activeFrame);
  const acceleration = activeView.motion.acceleration;
  const tires = projectTires(activeView, activeSchema.definitions.find((item) => item.semanticId === "tires.tire-pressure")?.unit, config.unit);
  const fuel = projectFuel(activeView, activeFrame.context.pit, activeSchema.definitions.find((item) => item.semanticId === "fuel.fuel-capacity")?.unit);
  const tiresDataStatus = overlayTiresStatus(activeSchema, tires);
  const fuelDataStatus = overlayFuelStatus(activeSchema, activeView, fuel);

  const { standings, raceDataStatus } = projectRace(activeSchema, activeView, racePosition);
  return {
    inputFrame: { streamId: activeFrame.streamId, sessionId: activeFrame.sessionId, sequence: activeFrame.sequence },
    status: "live", simulator: activeView.simulator, speed, speedUnit, gear, rpm, rpmFraction,
    throttlePct: pedal("inputs.accel", activeView.inputs.throttle),
    brakePct: pedal("inputs.brake", activeView.inputs.brake),
    steerPct: projectSteer(activeView),
    clutchPct: pedal("inputs.clutch", activeView.inputs.clutch),
    lapNumber: positiveInteger(activeView.timing.lapNumber) ? activeView.timing.lapNumber : undefined,
    totalLaps: positiveInteger(activeView.timing.totalLaps) ? activeView.timing.totalLaps : undefined,
    currentLapS: finite(activeView.timing.currentLapS) ? activeView.timing.currentLapS : undefined,
    lastLapS: positive(activeView.timing.lastLapS) ?? positive(sectors?.lastLapTime),
    bestLapS: positive(activeView.timing.bestLapS) ?? positive(sectors?.bestLapTime),
    estimatedLapS,
    sectors: projectSectors(sectors),
    sectorsDataStatus: sectorsAvailability(sectors),
    tires,
    tiresDataStatus,
    fuel,
    fuelDataStatus,
    gLat: overlayGForce(acceleration?.x),
    gLon: overlayGForce(acceleration?.z),
    weather: projectWeather(activeView),
    ers: projectErs(activeView, readIndexedValue(indexed, activeFrame, "identity.telemetry-wire-format")),
    hybrid: projectHybrid(activeView),
    electronics: projectElectronics(activeView),
    racePosition, deltaToBestS, standings, raceDataStatus, damage, damageDataStatus,
  };
}
