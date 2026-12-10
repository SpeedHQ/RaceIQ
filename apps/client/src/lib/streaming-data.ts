import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { getFuelAmount, getFuelDisplaySemantic, type FuelDisplay } from "@raceiq/shared/games/telemetry";
import { getF1ErsDeployModeName, type F1ErsDeployModeName } from "@raceiq/shared/telemetry/f1-2025";
import { convertSpeed, speedLabel } from "@raceiq/frontend-pure/speed";
import { indexTelemetrySchema, primaryTireTemperatureC, readIndexedValue } from "./live-telemetry-view";
import type { LiveTelemetryView } from "./live-telemetry-view";
import type { OverlayConfig } from "./streaming-config";

export interface OverlayCompetitor {
  sourceIndex: number;
  position: number;
  name?: string;
  gapToLeaderS?: number;
  isPlayer: boolean;
}
export interface OverlayDamageRow { semanticId: string; labelKey: string; pct?: number; }
export const OVERLAY_CORNERS = ["fl", "fr", "rl", "rr"] as const;
export type OverlayCorner = (typeof OVERLAY_CORNERS)[number];
export interface OverlayWheel { tempC?: number; healthPct?: number; pressurePsi?: number; brakeTempC?: number }
export interface OverlayTires {
  wheels: Readonly<Record<OverlayCorner, OverlayWheel>>;
  compound?: string;
  thresholdsC?: { cold: number; warm: number; hot: number };
}
export interface OverlaySectors {
  count: number;
  /** Zero-based index of the sector being driven. */
  current: number;
  currentTimes: readonly (number | undefined)[];
  lastTimes: readonly (number | undefined)[];
  bestTimes: readonly (number | undefined)[];
}
export interface OverlayFuel extends FuelDisplay {
  perLap?: number;
  lapsRemaining?: number;
  pitInLaps?: number;
  limitedBy?: "fuel" | "tires";
}
export interface OverlayErs {
  format2026: boolean;
  storePct?: number;
  storeJ?: number;
  mode?: F1ErsDeployModeName;
  deployedJ?: number;
  harvestedJ?: number;
  drsActive?: boolean;
  drsAvailable?: boolean;
}
export interface OverlayWeather {
  airTempC?: number;
  trackTempC?: number;
  rainPct?: number;
  /** F1 25 weather enumeration; other games use their own codes and are not labelled. */
  f1Kind?: number;
}
export interface OverlayData {
  status: "live" | "waiting" | "disconnected" | "stale";
  simulator?: GameId;
  damage: readonly OverlayDamageRow[];
  distanceDrivenM?: number;
  damageDataStatus: "available" | "unsupported" | "waiting";
  speed?: number;
  speedUnit: "km/h" | "mph";
  gear?: string;
  rpm?: number;
  rpmFraction?: number;
  throttlePct?: number;
  brakePct?: number;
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
  standings: readonly OverlayCompetitor[];
  nearby: readonly OverlayCompetitor[];
  raceDataStatus: "available" | "unsupported" | "waiting";
}
const ACC_DAMAGE: readonly Omit<OverlayDamageRow, "pct">[] = ["front", "rear", "left", "right", "centre"].map((part) => ({ semanticId: `damage.car-damage-${part}`, labelKey: `streaming_damage_${part}` }));
const F1_DAMAGE: readonly Omit<OverlayDamageRow, "pct">[] = [
  { semanticId: "damage.front-left-wing-damage", labelKey: "f1live_damage_fl_wing" },
  { semanticId: "damage.front-right-wing-damage", labelKey: "f1live_damage_fr_wing" },
  { semanticId: "damage.rear-wing-damage", labelKey: "f1live_damage_rear_wing" },
  { semanticId: "damage.floor-damage", labelKey: "f1live_damage_floor" },
  { semanticId: "damage.diffuser-damage", labelKey: "f1live_damage_diffuser" },
  { semanticId: "damage.sidepod-damage", labelKey: "f1live_damage_sidepod" },
];
const STANDARD_GRAVITY = 9.81;
const F1_ERS_MAX_ENERGY_J = 4_000_000;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const positive = (value: unknown): number | undefined => finite(value) && value > 0 ? value : undefined;
const positiveInteger = (value: unknown): value is number => finite(value) && Number.isInteger(value) && value > 0;
const empty = (status: OverlayData["status"], config: OverlayConfig, raceDataStatus: OverlayData["raceDataStatus"] = "waiting"): OverlayData => ({
  status,
  speedUnit: speedLabel(config.unit === "metric" ? "kmh" : "mph") as "km/h" | "mph",
  standings: [], nearby: [], raceDataStatus, damage: [], damageDataStatus: "waiting", weather: {},
});

function projectSectors(sectors: LiveTelemetryFrameMessageV1["context"]["sectors"]): OverlaySectors | undefined {
  if (!sectors || !positiveInteger(sectors.sectorCount) || sectors.sectorCount > 6) return undefined;
  const count = sectors.sectorCount;
  const times = (values: readonly number[] | undefined) => Array.from({ length: count }, (_, index) => positive(values?.[index]));
  const current = Number.isInteger(sectors.currentSector) && sectors.currentSector >= 0 && sectors.currentSector < count ? sectors.currentSector : 0;
  return { count, current, currentTimes: times(sectors.currentTimes), lastTimes: times(sectors.lastTimes), bestTimes: times(sectors.bestTimes) };
}

function projectTires(view: LiveTelemetryView): OverlayTires | undefined {
  const tires = view.tires;
  const wheels = Object.fromEntries(OVERLAY_CORNERS.map((corner) => {
    const wear = tires.wear?.[corner];
    const wheel: OverlayWheel = {
      tempC: primaryTireTemperatureC(tires, corner),
      healthPct: finite(wear) ? Math.max(0, Math.min(100, (1 - wear) * 100)) : undefined,
      pressurePsi: positive(tires.pressurePsi?.[corner]),
      brakeTempC: finite(tires.brakeTemperatureC?.[corner]) ? tires.brakeTemperatureC[corner] : undefined,
    };
    return [corner, wheel];
  })) as Record<OverlayCorner, OverlayWheel>;
  const hasData = OVERLAY_CORNERS.some((corner) => Object.values(wheels[corner]).some((value) => value !== undefined));
  if (!hasData) return undefined;
  const compound = typeof tires.compound === "string" && tires.compound.trim() ? tires.compound.trim() : undefined;
  return { wheels, compound, thresholdsC: tryGetGame(view.simulator)?.tireTempThresholds };
}

function projectFuel(view: LiveTelemetryView, pit: LiveTelemetryFrameMessageV1["context"]["pit"]): OverlayFuel | undefined {
  const spec = tryGetGame(view.simulator)?.telemetry.fuel;
  if (!spec || !finite(view.fuel.amount) || view.fuel.amount < 0) return undefined;
  const display = getFuelDisplaySemantic(view.fuel.amount, positive(view.fuel.capacity), spec);
  const perLap = positive(pit?.fuelPerLap);
  return {
    ...display,
    perLap: perLap === undefined ? undefined : getFuelAmount(perLap, spec).amount,
    lapsRemaining: finite(pit?.fuelLapsRemaining) && pit.fuelLapsRemaining >= 0 ? pit.fuelLapsRemaining : undefined,
    pitInLaps: finite(pit?.pitInLaps) && pit.pitInLaps >= 0 ? pit.pitInLaps : undefined,
    limitedBy: pit?.limitedBy ?? undefined,
  };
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

export function projectOverlayData(
  schema: LiveTelemetrySchemaMessageV1 | null,
  frame: LiveTelemetryFrameMessageV1 | null,
  view: LiveTelemetryView | null,
  connected: boolean,
  ageMs: number,
  config: OverlayConfig,
): OverlayData {
  if (!connected) return empty("disconnected", config);
  if (!schema || !frame || !view || schema.schemaId !== frame.schemaId ||
    view.streamId !== frame.streamId || view.sessionId !== frame.sessionId || view.sequence !== frame.sequence) return empty("waiting", config);
  if (ageMs > 2000) return empty("stale", config);
  const damageSchema = view.simulator === "acc" || view.simulator === "ac-evo"
    ? ACC_DAMAGE
    : view.simulator === "f1-2025" ? F1_DAMAGE : [];
  const indexed = indexTelemetrySchema(schema);
  const damage = damageSchema.map(({ semanticId, labelKey }) => {
    const definition = schema.definitions.find((item) => item.semanticId === semanticId);
    const candidate = readIndexedValue(indexed, frame, semanticId);
    const pct = (definition?.mappingStatus === "direct" || definition?.mappingStatus === "normalized") && definition.unit?.trim() === "%" &&
      finite(candidate) && candidate >= 0 && candidate <= 100 ? candidate : undefined;
    return { semanticId, labelKey, pct };
  });
  const damageDataStatus: OverlayData["damageDataStatus"] = damage.length === 0
    ? "unsupported"
    : damage.some((row) => row.pct !== undefined) ? "available" : "waiting";
  const speedUnit = speedLabel(config.unit === "metric" ? "kmh" : "mph") as "km/h" | "mph";
  const speed = finite(view.motion.speedMps) ? Math.round(convertSpeed(view.motion.speedMps, config.unit === "metric" ? "kmh" : "mph")) : undefined;
  const gearValue = view.inputs.gear;
  const gear = finite(gearValue) ? gearValue === 0 ? "R" : gearValue === 1 ? "N" : gearValue >= 2 ? String(gearValue - 1) : undefined : undefined;
  const rpm = finite(view.engine.rpm) ? view.engine.rpm : undefined;
  const rpmFraction = rpm !== undefined && finite(view.engine.maxRpm) && view.engine.maxRpm > 0 ? Math.max(0, Math.min(1, rpm / view.engine.maxRpm)) : undefined;
  const pedal = (semanticId: string, value: number | undefined): number | undefined => {
    if (!finite(value)) return undefined;
    const definition = schema.definitions.find((item) => item.semanticId === semanticId);
    const unit = definition?.unit?.trim();
    const pct = unit === "0–255" || unit === "0-255" ? value / 255 * 100 : unit === "%" ? value : unit === "ratio" ? value * 100 : undefined;
    return pct === undefined ? undefined : Math.max(0, Math.min(100, pct));
  };
  const racePosition = positiveInteger(view.timing.racePosition) ? view.timing.racePosition : undefined;
  const sectors = frame.context.sectors;
  const hasProjectionReference = sectors && finite(sectors.estimatedLap) && sectors.estimatedLap > 0 && finite(sectors.bestLapTime) && sectors.bestLapTime > 0;
  const deltaToBestS = hasProjectionReference && finite(sectors.deltaToBest) ? sectors.deltaToBest : undefined;
  const acceleration = view.motion.acceleration;
  const weather = view.weather;

  let standings: OverlayCompetitor[] = [];
  let nearby: OverlayCompetitor[] = [];
  let raceDataStatus: OverlayData["raceDataStatus"] = "unsupported";
  if (view.simulator === "f1-2025") {
    const candidates = view.competitors.flatMap((competitor, sourceIndex) => positiveInteger(competitor.position)
      ? [{ sourceIndex, position: competitor.position, name: typeof competitor.name === "string" ? competitor.name : undefined, gapToLeaderS: finite(competitor.gapToLeaderS) ? competitor.gapToLeaderS : undefined, isPlayer: competitor.position === racePosition }]
      : []);
    const counts: Record<number, number> = {};
    for (const row of candidates) counts[row.position] = (counts[row.position] ?? 0) + 1;
    standings = candidates.filter((row) => counts[row.position] === 1).sort((a, b) => a.position - b.position);
    raceDataStatus = standings.length ? "available" : "waiting";
    if (racePosition !== undefined) {
      const playerIndex = standings.findIndex((row) => row.position === racePosition);
      if (playerIndex >= 0) nearby = standings.slice(Math.max(0, playerIndex - 2), playerIndex + 3);
    }
  }
  return {
    inputFrame: { streamId: frame.streamId, sessionId: frame.sessionId, sequence: frame.sequence },
    status: "live", simulator: view.simulator, speed, speedUnit, gear, rpm, rpmFraction,
    throttlePct: pedal("inputs.accel", view.inputs.throttle),
    brakePct: pedal("inputs.brake", view.inputs.brake),
    clutchPct: pedal("inputs.clutch", view.inputs.clutch),
    lapNumber: positiveInteger(view.timing.lapNumber) ? view.timing.lapNumber : undefined,
    totalLaps: positiveInteger(view.timing.totalLaps) ? view.timing.totalLaps : undefined,
    currentLapS: finite(view.timing.currentLapS) ? view.timing.currentLapS : undefined,
    lastLapS: positive(view.timing.lastLapS),
    bestLapS: positive(view.timing.bestLapS),
    estimatedLapS: hasProjectionReference ? sectors.estimatedLap : undefined,
    sectors: projectSectors(sectors),
    tires: projectTires(view),
    fuel: projectFuel(view, frame.context.pit),
    gLat: finite(acceleration?.x) ? -acceleration.x / STANDARD_GRAVITY : undefined,
    gLon: finite(acceleration?.z) ? -acceleration.z / STANDARD_GRAVITY : undefined,
    weather: {
      airTempC: finite(weather.airTemperatureC) ? weather.airTemperatureC : undefined,
      trackTempC: finite(weather.trackTemperatureC) ? weather.trackTemperatureC : undefined,
      rainPct: finite(weather.rainPercent) && weather.rainPercent >= 0 ? Math.min(100, weather.rainPercent) : undefined,
      f1Kind: view.simulator === "f1-2025" && finite(weather.kind) && Number.isInteger(weather.kind) && weather.kind >= 0 ? weather.kind : undefined,
    },
    ers: projectErs(view, readIndexedValue(indexed, frame, "identity.telemetry-wire-format")),
    racePosition, deltaToBestS, standings, nearby, raceDataStatus, damage, damageDataStatus,
  };
}
