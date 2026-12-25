import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import damageCallouts from "../../../contracts/damage-callouts.json";
import type { GameId } from "@raceiq/shared/games/ids";
import { defineHandler, type Emit, type HandlerFrame } from "../types";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

type TyreBucket = "cold" | "normal" | "hot" | "cooking";
const tyreBucket = (temperature: number): TyreBucket =>
  temperature <= 70 ? "cold" : temperature >= 180 ? "cooking" : temperature >= 100 ? "hot" : "normal";

interface TyreState { armed: boolean; previous?: { startLap?: number; bucket?: string } }
const createTyreState = (): TyreState => ({ armed: false });

const fourCornerAverage = (raw: unknown): number | undefined =>
  Array.isArray(raw) && raw.length === 4 && raw.every(finite) ? raw.reduce((a, b) => a + b, 0) / 4 : undefined;

type CoreTyreFrame = HandlerFrame<"timing.lap-number" | "tire.temperature.core", never>;
type SurfaceTyreFrame = HandlerFrame<"timing.lap-number" | "tire.temperature.surface.representative", never>;
type CoreTyreEmit = Emit<"tyre-temperature", "tyres-cold" | "tyres-hot" | "tyres-cooking">;
type SurfaceTyreEmit = Emit<"tyre-temperature", "tyres-cold" | "tyres-hot" | "tyres-cooking" | "tyres-normal">;

const SECTOR_TYRE_EVIDENCE: TelemetryVariableId[] = ["timing.lap-number", "timing.sector.current-index", "tire.temperature.core"];
const MID_LAP_TYRE_EVIDENCE: TelemetryVariableId[] = ["timing.lap-number", "timing.lap-fraction", "tire.temperature.core"];
const SURFACE_TYRE_EVIDENCE: TelemetryVariableId[] = ["timing.lap-number", "tire.temperature.surface.representative"];
const MIN_LAPS_BETWEEN_CORE_CALLS = 2;
const CORE_MEASUREMENT_SECTOR = 2;

interface CoreMeasurement { sector?: number; coldFromFirstLap?: boolean; evidence: TelemetryVariableId[] }
const SECTOR_MEASUREMENT: CoreMeasurement = { sector: CORE_MEASUREMENT_SECTOR, evidence: SECTOR_TYRE_EVIDENCE };
const MID_LAP_MEASUREMENT: CoreMeasurement = { coldFromFirstLap: true, evidence: MID_LAP_TYRE_EVIDENCE };

const freshOk = <Id extends TelemetryVariableId>(frame: HandlerFrame<Id, never>, id: Id): unknown =>
  frame.hasFresh(id) ? frame.ok(id) : undefined;

const armTyres = (state: TyreState, lap: unknown, temps: number | undefined): boolean => {
  if (state.armed) return false;
  state.armed = true;
  state.previous = { startLap: finite(lap) ? lap : undefined, bucket: finite(temps) ? tyreBucket(temps) : undefined };
  return true;
};

const coreCallDue = (previous: TyreState["previous"], bucket: TyreBucket, lap: number): boolean =>
  previous?.bucket !== bucket && finite(previous?.startLap) && lap >= previous.startLap + MIN_LAPS_BETWEEN_CORE_CALLS;

function stepCoreTyres(
  { frame, context }: { frame: CoreTyreFrame; context: { pit: boolean } },
  state: TyreState,
  measurement: CoreMeasurement | undefined,
  emit: CoreTyreEmit,
): void {
  const lap = freshOk(frame, "timing.lap-number");
  const temps = fourCornerAverage(freshOk(frame, "tire.temperature.core"));
  const previous = state.previous;
  if (armTyres(state, lap, undefined)) return;
  if (!finite(lap) || !measurement || context.pit || !finite(temps)) return;
  observeCoreTyres(state, previous, lap, temps, measurement, emit);
}

function observeCoreTyres(
  state: TyreState,
  previous: TyreState["previous"],
  lap: number,
  temps: number,
  { sector, coldFromFirstLap, evidence }: CoreMeasurement,
  emit: CoreTyreEmit,
): void {
  const bucket = tyreBucket(temps);
  const firstCold = coldFromFirstLap === true && bucket === "cold" && previous?.bucket === undefined;
  if (!firstCold && !coreCallDue(previous, bucket, lap)) return;
  state.previous = { startLap: previous?.startLap, bucket };
  if (bucket === "normal") return;
  emit(`tyres-${bucket}`, sector === undefined ? { lap, temperature: temps } : { lap, temperature: temps, sector }, evidence);
}


function stepSurfaceTyres(
  { frame, context }: { frame: SurfaceTyreFrame; context: { pit: boolean } },
  state: TyreState,
  emit: SurfaceTyreEmit,
): void {
  const lap = freshOk(frame, "timing.lap-number");
  const temps = fourCornerAverage(freshOk(frame, "tire.temperature.surface.representative"));
  const previous = state.previous;
  if (armTyres(state, lap, temps)) return;
  if (!finite(lap) || context.pit || !finite(temps)) return;
  const bucket = tyreBucket(temps);
  state.previous = { startLap: lap, bucket };
  if (previous?.bucket === bucket || previous?.startLap === lap) return;
  emit(`tyres-${bucket}`, { lap, temperature: temps }, SURFACE_TYRE_EVIDENCE);
}

export const tyreTemperatureFromCore = defineHandler({
  event: "tyre-temperature", method: "core temperature bucket in sector 2",
  requires: ["timing.lap-number", "timing.sector.current-index", "tire.temperature.core"],
  readiness: ["race.pit-status"],
  optional: [],
  emits: ["tyres-cold", "tyres-hot", "tyres-cooking"],
  createState: createTyreState,
  run: (input, state, emit) => {
    const inSector = freshOk(input.frame, "timing.sector.current-index") === CORE_MEASUREMENT_SECTOR;
    stepCoreTyres(input, state, inSector ? SECTOR_MEASUREMENT : undefined, emit);
  },
});

const inMiddleThird = (fraction: unknown): boolean => finite(fraction) && fraction >= 1 / 3 && fraction < 2 / 3;

export const tyreTemperatureFromCoreAtMidLap = defineHandler({
  event: "tyre-temperature", method: "core temperature bucket at mid-lap",
  requires: ["timing.lap-number", "timing.lap-fraction", "tire.temperature.core"],
  readiness: ["race.pit-status"],
  optional: [],
  emits: ["tyres-cold", "tyres-hot", "tyres-cooking"],
  createState: createTyreState,
  run: (input, state, emit) => {
    const midLap = inMiddleThird(freshOk(input.frame, "timing.lap-fraction"));
    stepCoreTyres(input, state, midLap ? MID_LAP_MEASUREMENT : undefined, emit);
  },
});

export const tyreTemperatureFromSurface = defineHandler({
  event: "tyre-temperature", method: "surface temperature bucket per lap",
  requires: ["timing.lap-number", "tire.temperature.surface.representative"],
  readiness: [],
  optional: [],
  emits: ["tyres-cold", "tyres-hot", "tyres-cooking", "tyres-normal"],
  createState: createTyreState,
  run: (input, state, emit) => stepSurfaceTyres(input, state, emit),
});

const WATER_HOT_C = 110;
const WATER_CLEAR_C = 100;
const WATER_WARMUP_MS = 120000;

interface WaterState { started?: number; hot?: boolean }
type WaterFrame = HandlerFrame<"engine.coolant-temperature", never>;

const waterChange = (temp: number, hot: boolean | undefined): boolean | undefined => {
  if (temp >= WATER_HOT_C && !hot) return true;
  return temp <= WATER_CLEAR_C && hot ? false : undefined;
};

function stepWater(
  { frame, context, sessionTimeMs }: { frame: WaterFrame; context: { pit: boolean }; sessionTimeMs: number },
  state: WaterState,
  emit: Emit<"water-temperature", "water-temperature-hot" | "water-temperature-clear">,
): void {
  const temp = freshOk(frame, "engine.coolant-temperature");
  if (!finite(temp)) return;
  state.started ??= sessionTimeMs;
  if (context.pit || sessionTimeMs - state.started < WATER_WARMUP_MS) return;
  const hot = waterChange(temp, state.hot);
  if (hot === undefined) return;
  state.hot = hot;
  emit(hot ? "water-temperature-hot" : "water-temperature-clear", { temperature: temp }, ["engine.coolant-temperature"]);
}

export const waterTemperatureWithPitGate = defineHandler({
  event: "water-temperature", method: "coolant hysteresis",
  requires: ["engine.coolant-temperature"], readiness: ["race.pit-status"], optional: [],
  emits: ["water-temperature-hot", "water-temperature-clear"],
  createState: (): WaterState => ({}),
  run: (input, state, emit) => stepWater(input, state, emit),
});

export const waterTemperature = defineHandler({
  event: "water-temperature", method: "coolant hysteresis",
  requires: ["engine.coolant-temperature"], readiness: [], optional: [],
  emits: ["water-temperature-hot", "water-temperature-clear"],
  createState: (): WaterState => ({}),
  run: (input, state, emit) => stepWater(input, state, emit),
});

type DamageSignal = (typeof damageCallouts)[number];
interface DamageReading { level: number | null; value: number }
interface DamageState { zones: Record<string, DamageReading> }

const damageSignalsByGame = (game: GameId): readonly DamageSignal[] =>
  damageCallouts.filter((signal) => signal.simulators.includes(game));

const FLAG_LEVELS = new Map<unknown, number>([[true, 1], [1, 1], [false, 0], [0, 0]]);

const percentageLevel = (value: number): number | null => {
  if (value > 100) return null;
  if (value <= 5) return 0;
  return value >= 60 ? 3 : value >= 30 ? 2 : 1;
};

const bitfieldLevel = (value: number, mask: number): number | null => {
  if (!Number.isInteger(value) || value > 0xffffffff) return null;
  return (value & mask) !== 0 ? 1 : 0;
};

const numericLevel = (signal: DamageSignal, value: number): number | null => {
  switch (signal.kind) {
    case "percentage": return percentageLevel(value);
    case "bodywork": return value > .05 ? 1 : 0;
    case "bitfield": return bitfieldLevel(value, signal.mask!);
    default: return value > 0 ? 1 : 0;
  }
};

function damageLevel(signal: DamageSignal, value: unknown): number | null {
  if (signal.kind === "flag") return FLAG_LEVELS.get(value) ?? null;
  return !finite(value) || value < 0 ? null : numericLevel(signal, value);
}

const zoneValue = (raw: unknown, index: number | undefined): unknown =>
  index === undefined ? raw : Array.isArray(raw) && raw.length === 4 ? raw[index] : undefined;

const numericValue = (value: unknown): number => typeof value === "boolean" ? Number(value) : finite(value) ? value : 0;

const unchanged = (zone: DamageReading, level: number | null, value: number): boolean =>
  (level === zone.level || (level === null && zone.level === 0)) && ((level ?? 0) === 0 || value === zone.value);

interface WarningBitGate<Opt extends TelemetryVariableId> {
  optional: readonly Opt[];
  /** Warning bits that say nothing about the car right now, so their zones read as unknown. */
  hiddenBits(frame: HandlerFrame<TelemetryVariableId, never>, sessionTimeMs: number): number;
}

const ALL_WARNING_BITS = 0xffffffff;
const IRACING_STALLED_BIT = 0x8;
const IRACING_BITS_HIDDEN_BY_STALL = 0x1 | 0x2 | 0x4 | 0x40;
const IRACING_ENGINE_WARMUP_MS = 60_000;

export const iracingEngineWarningGate = {
  optional: ["race.is-race-on", "race.on-pit-road", "engine.voltage"] as const,
  hiddenBits(frame: HandlerFrame<TelemetryVariableId, never>, sessionTimeMs: number): number {
    const voltage = frame.ok("engine.voltage");
    const driving = frame.ok("race.is-race-on") === true && frame.ok("race.on-pit-road") === false;
    if (!driving || sessionTimeMs <= IRACING_ENGINE_WARMUP_MS || (finite(voltage) && voltage <= 0)) return ALL_WARNING_BITS;
    const warnings = frame.ok("engine.engine-warnings");
    return finite(warnings) && (warnings & IRACING_STALLED_BIT) !== 0 ? IRACING_BITS_HIDDEN_BY_STALL : 0;
  },
};

export function damageReportedFromZones<const Req extends TelemetryVariableId, const Opt extends TelemetryVariableId = never>(
  game: GameId, requires: readonly Req[], gate?: WarningBitGate<Opt>,
) {
  const signals = damageSignalsByGame(game);
  const optional: readonly Opt[] = gate?.optional ?? [];
  return defineHandler({
    event: "damage-reported", method: `${game} damage zones`,
    requires, readiness: [], optional, gate: "any",
    emits: ["damage-reported"],
    createState: (): DamageState => ({ zones: {} }),
    run({ frame, sessionTimeMs }, state, emit) {
      const hiddenBits = gate?.hiddenBits(frame, sessionTimeMs) ?? 0;
      for (const signal of signals) {
        const hidden = signal.kind === "bitfield" && (signal.mask! & hiddenBits) !== 0;
        const raw = hidden ? undefined : zoneValue(freshOk(frame, signal.semanticId as Req), signal.index);
        const level = damageLevel(signal, raw);
        const value = numericValue(raw);
        const zone = state.zones[signal.component] ??= { level: 0, value: 0 };
        if (unchanged(zone, level, value)) continue;
        zone.level = level;
        zone.value = value;
        emit("damage-reported", { component: signal.component, level, value, critical: signal.critical ?? false }, [signal.semanticId as TelemetryVariableId]);
      }
    },
  });
}
