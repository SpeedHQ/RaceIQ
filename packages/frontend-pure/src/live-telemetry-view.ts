import type { GameId } from "@raceiq/shared/games/ids";
import type { OpponentSourceStatusV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LmuLiveContextWire } from "@raceiq/shared/telemetry/lmu-context";
import type { FreshnessState, ResolutionState } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LastPitTires } from "@raceiq/shared/telemetry/live/last-pit-tires";

type WheelValues<T> = Readonly<{ fl: T; fr: T; rl: T; rr: T }>;
type TireSurfaceBand = "representative" | "inner" | "middle" | "outer";
type TireCarcassBand = "left" | "middle" | "right";
type TireTemperatureProfile<Band extends string> = WheelValues<Readonly<Partial<Record<Band, number>>>>;
export interface LiveCompetitorView {
  carIndex?: number;
  carNumber?: string;
  classId?: number | string;
  className?: string;
  lapsComplete?: number;
  connected?: boolean;
  position?: number;
  worldX?: number;
  worldZ?: number;
  name?: string;
  gapToAheadS?: number;
  gapToLeaderS?: number;
  tireCompound?: string | number;
  tireAge?: number;
  pitStatus?: number | boolean | string;
  pitStops?: number;
  lastLapS?: number;
  lastLapValid?: boolean;
  lastS1S?: number;
  lastS2S?: number;
  lastS3S?: number;
}

const accCompetitorFields = [
  ["carIndex", "race.competitor.car-index", "number"],
  ["name", "race.competitor.driver-name", "string"],
  ["classId", "race.competitor.car-class-id", "class"],
  ["className", "race.competitor.car-class-name", "string"],
  ["position", "race.competitor.position", "number"],
  ["lapsComplete", "race.competitor.laps-complete", "number"],
  ["pitStatus", "race.competitor.pit-status", "string"],
  ["connected", "race.competitor.connected", "boolean"],
  ["lastLapS", "timing.competitor.last-lap-time", "number"],
  ["lastLapValid", "timing.competitor.last-lap-valid", "boolean"],
] as const;

let lastAccInputs: readonly unknown[] | null = null;
let lastAccRows: LiveCompetitorView[] = [];

export function normalizeAccCompetitors(frame: {
  values: Readonly<Record<string, unknown>>;
  states: Readonly<Record<string, ResolutionState>>;
  freshness: Readonly<Record<string, FreshnessState>>;
  opponentSource: OpponentSourceStatusV1 | null;
}): LiveCompetitorView[] {
  if (frame.opponentSource?.state !== "available") return [];
  const freshValue = (id: string) => frame.states[id] === "ok" && frame.freshness[id] === "fresh" ? frame.values[id] : undefined;
  const playerCarIndex = freshValue("identity.player-car-index");
  if (typeof playerCarIndex !== "number" || !Number.isFinite(playerCarIndex)) return [];
  const arrays = accCompetitorFields.map(([, id]) => freshValue(id));
  const gapArrays = [freshValue("timing.competitor.gap-to-ahead"), freshValue("timing.competitor.gap-to-leader")];
  const worldArrays = [freshValue("motion.competitor.position-x"), freshValue("motion.competitor.position-z")];
  const inputs = [playerCarIndex, ...arrays, ...gapArrays, ...worldArrays];
  if (lastAccInputs && inputs.every((input, index) => Object.is(input, lastAccInputs![index]))) return lastAccRows;
  lastAccInputs = inputs;
  lastAccRows = normalizeAccRows(playerCarIndex, arrays, freshValue);
  return lastAccRows;
}

function normalizeAccRows(playerCarIndex: number, arrays: readonly unknown[], freshValue: (id: string) => unknown): LiveCompetitorView[] {
  const indexes = arrays[0];
  if (!Array.isArray(indexes) || indexes.length === 0 || indexes.length > 64 || new Set(indexes).size !== indexes.length || !indexes.includes(playerCarIndex)) return [];
  if (!arrays.every((items, field) => Array.isArray(items) && items.length === indexes.length && items.every((item) => {
    const type = accCompetitorFields[field]![2];
    return type === "class"
      ? typeof item === "string" || (typeof item === "number" && Number.isFinite(item))
      : typeof item === type && (type !== "number" || Number.isFinite(item));
  }))) return [];
  const rows: LiveCompetitorView[] = indexes.map((_, index) => Object.fromEntries(
    accCompetitorFields.map(([key], field) => [key, (arrays[field] as unknown[])[index]]),
  ));
  for (const [key, id] of [
    ["gapToAheadS", "timing.competitor.gap-to-ahead"],
    ["gapToLeaderS", "timing.competitor.gap-to-leader"],
    ["worldX", "motion.competitor.position-x"],
    ["worldZ", "motion.competitor.position-z"],
  ] as const) {
    const items = freshValue(id);
    if (Array.isArray(items) && items.length === rows.length && items.every((item) => typeof item === "number" && Number.isFinite(item))) {
      rows.forEach((row, index) => { row[key] = items[index]; });
    }
  }
  return rows;
}
interface LiveTelemetryValueStatus {
  resolution: ResolutionState;
  freshness: FreshnessState;
}
export interface LiveTelemetryView {
  simulator: GameId;
  streamId: string;
  sessionId: number | null;
  sequence: number;
  observedAtMs: number;
  receivedAtMs: number;
  identity: { carId?: string; trackId?: string; carClass?: number; performanceIndex?: number; drivetrainType?: number; playerCarIndex?: number; playerCarClass?: number | string };
  opponentSource?: OpponentSourceStatusV1 | null;
  motion: {
    speedMps?: number;
    acceleration?: { x: number; z: number };
    position?: { x: number; z: number };
    attitude?: { roll: number; pitch: number; yaw: number };
    distanceM?: number;
  };
  inputs: { throttle?: number; brake?: number; clutch?: number; steer?: number; gear?: number };
  engine: { rpm?: number; idleRpm?: number; maxRpm?: number; powerW?: number; torqueNm?: number; boost?: number };
  fuel: { amount?: number; capacity?: number; batteryChargeFraction?: number; virtualEnergyFraction?: number };
  hybrid: { motorState?: number; regenKw?: number };
  timing: {
    lapNumber?: number;
    currentLapS?: number;
    lastLapS?: number;
    bestLapS?: number;
    totalLaps?: number;
    lapFraction?: number;
    racePosition?: number;
    timeLeftS?: number;
  };
  tires: {
    surfaceTemperatureC?: TireTemperatureProfile<TireSurfaceBand>;
    coreTemperatureC?: WheelValues<number>;
    carcassAverageTemperatureC?: WheelValues<number>;
    carcassTemperatureC?: TireTemperatureProfile<TireCarcassBand>;
    wear?: WheelValues<number>;
    pressurePsi?: WheelValues<number>;
    slipAngleRad?: WheelValues<number>;
    normalizedSlipAngle?: WheelValues<number>;
    slipRatio?: WheelValues<number>;
    combinedSlip?: WheelValues<number>;
    rotationRadS?: WheelValues<number>;
    suspensionNormalized?: WheelValues<number>;
    suspensionTravelM?: WheelValues<number>;
    brakeTemperatureC?: WheelValues<number>;
    brakePadRemainingMm?: WheelValues<number>;
    radiusM?: WheelValues<number>;
    surfaceRumble?: WheelValues<number>;
    puddleDepth?: WheelValues<number>;
    onRumbleStrip?: WheelValues<number>;
    compound?: string | number;
  };
  /** Set only for games that report tires at pit stops. Never live readings: show them with their age. */
  lastPitTires?: LastPitTires;
  weather: { kind?: number; airTemperatureC?: number; trackTemperatureC?: number; rainPercent?: number };
  aero: {
    drsActive?: boolean;
    drsAvailable?: boolean;
    activeAeroMode?: number;
    activeAeroAvailable?: boolean;
    activeAeroActivationDistanceM?: number;
  };
  electronics?: {
    overtakeAvailable?: boolean;
    overtakeActive?: boolean;
    overtakeActivationDistanceM?: number;
    tcLevel?: number;
    tcCut?: number;
    tcCutLevel?: number;
    absLevel?: number;
    tcActive?: boolean;
    absActive?: boolean;
    tcIntervention?: number;
    absIntervention?: number;
  };
  ers: { storeJ?: number; deployMode?: number; deployedThisLapJ?: number; harvestedThisLapJ?: number };
  damage: {
    frontLeftWingPct?: number;
    frontRightWingPct?: number;
    rearWingPct?: number;
    floorPct?: number;
    diffuserPct?: number;
    sidepodPct?: number;
    tyresPct?: WheelValues<number>;
    brakesPct?: WheelValues<number>;
    enginePct?: number;
    drsFault?: number;
    ersFault?: number;
    /** Kunos (ACC, AC Evo) native `carDamage` zone magnitudes; the scale is undocumented, so never a percentage. */
    carDamage?: { front?: number; rear?: number; left?: number; right?: number; centre?: number };
  };
  session: { type?: number | string };
  race: { pitStatus?: number | boolean | string };
  competitors: readonly LiveCompetitorView[];
  lmu?: LmuLiveContextWire;
  statusBySemanticId: Readonly<Record<string, LiveTelemetryValueStatus>>;
  valuesBySemanticId: Readonly<Record<string, unknown>>;
  unitsBySemanticId: Readonly<Record<string, string | null>>;
}

type Indexed = { schema: LiveTelemetrySchemaMessageV1; indexes: Map<string, number> };
export function indexTelemetrySchema(schema: LiveTelemetrySchemaMessageV1): Indexed {
  return { schema, indexes: new Map(schema.definitions.map((definition, index) => [definition.semanticId, index])) };
}
export function readIndexedValue(indexed: Indexed, frame: LiveTelemetryFrameMessageV1, semanticId: string): unknown {
  if (frame.schemaId !== indexed.schema.schemaId) return undefined;
  const index = indexed.indexes.get(semanticId);
  if (index === undefined || frame.states?.[index] || frame.freshness?.[index]) return undefined;
  return frame.values[index] ?? undefined;
}

export function primaryTireTemperatureC(
  tires: LiveTelemetryView["tires"],
  corner: keyof WheelValues<number>,
): number | undefined {
  return tires.surfaceTemperatureC?.[corner].representative
    ?? tires.coreTemperatureC?.[corner]
    ?? tires.carcassTemperatureC?.[corner].middle;
}
export function primaryTireTemperaturesC(
  tires: LiveTelemetryView["tires"],
): WheelValues<number> | undefined {
  const fl = primaryTireTemperatureC(tires, "fl");
  const fr = primaryTireTemperatureC(tires, "fr");
  const rl = primaryTireTemperatureC(tires, "rl");
  const rr = primaryTireTemperatureC(tires, "rr");
  return fl === undefined || fr === undefined || rl === undefined || rr === undefined
    ? undefined
    : { fl, fr, rl, rr };
}
const UNLIMITED_SESSION_SECONDS = 604800;

function normalizeTimeLeftSeconds(raw: number | undefined, divisor: number): number | undefined {
  if (raw === undefined) return undefined;
  const seconds = raw / divisor;
  return seconds > 0 && seconds < UNLIMITED_SESSION_SECONDS ? seconds : undefined;
}

export function buildLiveTelemetryView(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): LiveTelemetryView | undefined {
  if (frame.schemaId !== schema.schemaId) return undefined;
  const indexed = indexTelemetrySchema(schema);
  const value = (semanticId: string) => readIndexedValue(indexed, frame, semanticId);
  const number = (semanticId: string): number | undefined => {
    const candidate = value(semanticId);
    return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : undefined;
  };
  const enumNumber = (semanticId: string): number | undefined => {
    const candidate = value(semanticId);
    if (typeof candidate === "number" && Number.isInteger(candidate)) return candidate;
    return typeof candidate === "string" && /^[0-9]+$/.test(candidate) ? Number(candidate) : undefined;
  };
  const numberOrString = (semanticId: string): number | string | undefined => {
    const candidate = value(semanticId);
    return typeof candidate === "string" || (typeof candidate === "number" && Number.isFinite(candidate)) ? candidate : undefined;
  };
  const ersDeployMode = (): number | undefined => {
    const candidate = value("fuel.ers-deploy-mode");
    if (typeof candidate === "number" && Number.isInteger(candidate) && candidate >= 0 && candidate <= 3) return candidate;
    return typeof candidate === "string" && /^[0-3]$/.test(candidate) ? Number(candidate) : undefined;
  };
  const boolean = (semanticId: string): boolean | undefined => {
    const candidate = value(semanticId);
    return typeof candidate === "boolean" ? candidate : undefined;
  };
  const stringId = (semanticId: string): string | undefined => {
    const candidate = value(semanticId);
    return typeof candidate === "string" ? candidate : undefined;
  };
  const wheel = (semanticId: string): WheelValues<number> | undefined => {
    const candidate = value(semanticId);
    if (!Array.isArray(candidate) || candidate.length < 4 || !candidate.slice(0, 4).every((item) => typeof item === "number" && Number.isFinite(item))) return undefined;
    return { fl: candidate[0] as number, fr: candidate[1] as number, rl: candidate[2] as number, rr: candidate[3] as number };
  };
  const wheelCelsius = (semanticId: string): WheelValues<number> | undefined => {
    const index = indexed.indexes.get(semanticId);
    const unit = index === undefined ? undefined : schema.definitions[index]?.unit?.trim();
    if (unit !== "°C") return undefined;
    return wheel(semanticId);
  };
  const temperatureProfileC = <Band extends string>(
    channels: Readonly<Record<Band, string>>,
  ): TireTemperatureProfile<Band> | undefined => {
    const entries = Object.entries(channels) as [Band, string][];
    const values = entries.map(([band, semanticId]) => [band, wheelCelsius(semanticId)] as const);
    if (!values.some(([, wheels]) => wheels !== undefined)) return undefined;
    const at = (corner: keyof WheelValues<number>): Readonly<Partial<Record<Band, number>>> =>
      Object.fromEntries(
        values.flatMap(([band, wheels]) => wheels ? [[band, wheels[corner]]] : []),
      ) as Partial<Record<Band, number>>;
    return { fl: at("fl"), fr: at("fr"), rl: at("rl"), rr: at("rr") };
  };
  const vector = (xId: string, zId: string): { x: number; z: number } | undefined => {
    const x = number(xId);
    const z = number(zId);
    return x === undefined || z === undefined ? undefined : { x, z };
  };
  const attitude = (() => {
    const roll = number("motion.roll");
    const pitch = number("motion.pitch");
    const yaw = number("motion.yaw");
    return roll === undefined || pitch === undefined || yaw === undefined ? undefined : { roll, pitch, yaw };
  })();
  const statusBySemanticId: Record<string, LiveTelemetryValueStatus> = Object.fromEntries(
    schema.definitions.map((definition, index) => [definition.semanticId, { resolution: frame.states?.[index] ?? "ok", freshness: frame.freshness?.[index] ?? "fresh" }]),
  );
  const valuesBySemanticId: Record<string, unknown> = Object.fromEntries(
    schema.definitions.map((definition, index) => [definition.semanticId, frame.values[index]]),
  );
  const unitsBySemanticId: Record<string, string | null> = Object.fromEntries(
    schema.definitions.map((definition) => [definition.semanticId, definition.unit]),
  );
  const competitorFields = [
    ["carIndex", "race.competitor.car-index"],
    ["carNumber", "race.competitor.car-number"],
    ["name", "race.competitor.driver-name"],
    ["classId", "race.competitor.car-class-id"],
    ["className", "race.competitor.car-class-name"],
    ["position", "race.competitor.position"],
    ["lapsComplete", "race.competitor.laps-complete"],
    ["pitStatus", "race.competitor.pit-status"],
    ["connected", "race.competitor.connected"],
    ["lastLapS", "timing.competitor.last-lap-time"],
    ["lastLapValid", "timing.competitor.last-lap-valid"],
    ["gapToAheadS", "timing.competitor.gap-to-ahead"],
    ["gapToLeaderS", "timing.competitor.gap-to-leader"],
    ["tireCompound", "tires.competitor.compound"],
    ["tireAge", "tires.competitor.age"],
    ["pitStops", "race.competitor.pit-stops"],
    ["worldX", "motion.competitor.position-x"],
    ["worldZ", "motion.competitor.position-z"],
    ["lastS1S", "timing.sector.competitor-last.s1"],
    ["lastS2S", "timing.sector.competitor-last.s2"],
    ["lastS3S", "timing.sector.competitor-last.s3"],
  ] as const;
  const competitorArrays = competitorFields.map(([key, semanticId]) => [key, value(semanticId)] as const);
  const competitors: LiveCompetitorView[] = schema.simulator === "acc" ? normalizeAccCompetitors({
    values: Object.fromEntries([...accCompetitorFields.map(([, id]) => id), "identity.player-car-index", "motion.competitor.position-x", "motion.competitor.position-z", "timing.competitor.gap-to-ahead", "timing.competitor.gap-to-leader"].map((id) => [id, value(id)])),
    states: Object.fromEntries(Object.entries(statusBySemanticId).map(([id, status]) => [id, status.resolution])),
    freshness: Object.fromEntries(Object.entries(statusBySemanticId).map(([id, status]) => [id, status.freshness])),
    opponentSource: frame.context.opponentSource ?? null,
  }) : [];
  const competitorCount = schema.simulator === "acc" ? 0 : Math.max(0, ...competitorArrays.map(([, items]) => (Array.isArray(items) ? items.length : 0)));
  for (let index = 0; index < competitorCount; index++) {
    const competitor: LiveCompetitorView = {};
    for (const [key, items] of competitorArrays) if (Array.isArray(items) && items[index] !== undefined && items[index] !== null) (competitor as Record<string, unknown>)[key] = items[index];
    competitors.push(competitor);
  }
  const racePosition = number("race.race-position");
  const directPitStatus = numberOrString("race.pit-status");
  const onPitRoad = boolean("race.on-pit-road");
  const competitorPitStatus = racePosition === undefined ? undefined : competitors.find((competitor) => competitor.position === racePosition)?.pitStatus;
  const pitStatus = directPitStatus ?? (onPitRoad === undefined ? competitorPitStatus : onPitRoad ? "pit_lane" : "out");

  return {
    simulator: schema.simulator,
    streamId: frame.streamId,
    sessionId: frame.sessionId,
    sequence: frame.sequence,
    receivedAtMs: frame.receivedAtMs,
    observedAtMs: frame.observedAt.milliseconds,
    identity: {
      carId: stringId("identity.car-id"),
      trackId: stringId("identity.track-id"),
      carClass: number("identity.car-class"),
      performanceIndex: number("identity.car-performance-index"),
      drivetrainType: number("identity.drivetrain-type"),
      playerCarIndex: number("identity.player-car-index"),
      playerCarClass: numberOrString("identity.player-car-class-id"),
    },
    opponentSource: frame.context.opponentSource ?? null,
    motion: {
      speedMps: number("motion.speed"),
      distanceM: number("timing.distance-traveled"),
      position: vector("motion.position-x", "motion.position-z"),
      acceleration: vector("motion.acceleration-x", "motion.acceleration-z"),
      attitude,
    },
    inputs: {
      throttle: number("inputs.accel"),
      brake: number("inputs.brake"),
      clutch: number("inputs.clutch"),
      steer: number("inputs.steer"),
      gear: number("inputs.gear"),
    },
    engine: {
      rpm: number("engine.current-engine-rpm"),
      idleRpm: number("engine.engine-idle-rpm"),
      maxRpm: number("engine.engine-max-rpm"),
      powerW: number("engine.power"),
      torqueNm: number("engine.torque"),
      boost: number("engine.boost"),
    },
    fuel: {
      amount: number("fuel.fuel"),
      capacity: number("fuel.fuel-capacity"),
      batteryChargeFraction: number("fuel.battery-charge-fraction"),
      virtualEnergyFraction: number("fuel.virtual-energy"),
    },
    hybrid: {
      motorState: enumNumber("hybrid.motor.state"),
      regenKw: number("diagnostics.regen-kw"),
    },
    timing: {
      lapNumber: number("timing.lap-number"),
      currentLapS: number("timing.current-lap"),
      lastLapS: number("timing.last-lap"),
      bestLapS: number("timing.best-lap"),
      totalLaps: number("timing.total-laps"),
      lapFraction: number("timing.lap-fraction"),
      racePosition,
      timeLeftS: normalizeTimeLeftSeconds(number("timing.session-time-left-ms"), 1000) ?? normalizeTimeLeftSeconds(number("timing.session-time-remain"), 1),
    },
    tires: {
      surfaceTemperatureC: temperatureProfileC<TireSurfaceBand>({
        representative: "tire.temperature.surface.representative",
        inner: "tire.temperature.surface.inner",
        middle: "tire.temperature.surface.middle",
        outer: "tire.temperature.surface.outer",
      }),
      coreTemperatureC: wheelCelsius("tire.temperature.core"),
      carcassAverageTemperatureC: wheelCelsius("tire.temperature.carcass.representative"),
      carcassTemperatureC: temperatureProfileC<TireCarcassBand>({
        left: "tire.temperature.carcass.left",
        middle: "tire.temperature.carcass.middle",
        right: "tire.temperature.carcass.right",
      }),
      wear: wheel("tires.tire-wear"),
      pressurePsi: wheel("tires.tire-pressure"),
      slipAngleRad: wheel("tires.tire-slip-angle"),
      normalizedSlipAngle: wheel("tires.normalized-tire-slip-angle"),
      slipRatio: wheel("tires.tire-slip-ratio"),
      combinedSlip: wheel("tires.tire-combined-slip"),
      rotationRadS: wheel("tires.wheel-rotation-speed"),
      suspensionNormalized: wheel("suspension.norm-suspension-travel"),
      suspensionTravelM: wheel("suspension.suspension-travel-m"),
      brakeTemperatureC: wheel("brakes.brake-temp"),
      brakePadRemainingMm: wheel("damage.brake-pad-wear"),
      radiusM: wheel("tires.tire-radius"),
      surfaceRumble: wheel("tires.surface-rumble"),
      puddleDepth: wheel("tires.wheel-in-puddle-depth"),
      onRumbleStrip: wheel("tires.wheel-on-rumble-strip"),
      compound: numberOrString("tires.tire-compound") ?? numberOrString("tires.tire-compound-name"),
    },
    lastPitTires: frame.context.lastPitTires,
    weather: {
      kind: number("weather.weather-type"),
      airTemperatureC: number("weather.air-temp"),
      trackTemperatureC: number("weather.track-temp"),
      rainPercent: number("weather.rain-percent"),
    },
    aero: {
      drsActive: boolean("aero.drs-active"),
      drsAvailable: boolean("aero.drs-available"),
      activeAeroMode: enumNumber("aero.active-aero-mode"),
      activeAeroAvailable: boolean("aero.active-aero-available"),
      activeAeroActivationDistanceM: number("aero.active-aero-activation-distance"),
    },
    electronics: {
      overtakeAvailable: boolean("electronics.overtake-available"),
      overtakeActive: boolean("electronics.overtake-active"),
      overtakeActivationDistanceM: number("electronics.overtake-activation-distance"),
      tcLevel: number("electronics.traction-control-level"),
      tcCut: number("electronics.tc-cut"),
      tcCutLevel: number("electronics.tc-cut-level"),
      absLevel: number("electronics.abs-level"),
      tcActive: boolean("electronics.tc-active"),
      absActive: boolean("electronics.abs-active"),
      tcIntervention: number("electronics.tc-intervention"),
      absIntervention: number("electronics.abs-intervention"),
    },
    ers: {
      storeJ: number("fuel.ers-store-energy"),
      deployMode: ersDeployMode(),
      deployedThisLapJ: number("fuel.ers-deployed"),
      harvestedThisLapJ: number("fuel.ers-harvested"),
    },
    damage: {
      frontLeftWingPct: number("damage.front-left-wing-damage"),
      frontRightWingPct: number("damage.front-right-wing-damage"),
      rearWingPct: number("damage.rear-wing-damage"),
      floorPct: number("damage.floor-damage"),
      diffuserPct: number("damage.diffuser-damage"),
      sidepodPct: number("damage.sidepod-damage"),
      tyresPct: wheel("damage.tyres-damage"),
      brakesPct: wheel("damage.brakes-damage"),
      enginePct: number("damage.engine-damage"),
      drsFault: number("damage.drs-fault"),
      ersFault: number("damage.ers-fault"),
      carDamage: {
        front: number("damage.car-damage-front"),
        rear: number("damage.car-damage-rear"),
        left: number("damage.car-damage-left"),
        right: number("damage.car-damage-right"),
        centre: number("damage.car-damage-centre"),
      },
    },
    session: { type: numberOrString("session.session-type") },
    race: { pitStatus },
    competitors,
    statusBySemanticId,
    valuesBySemanticId,
    unitsBySemanticId,
  };
}
