import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import damageCallouts from "../../../contracts/damage-callouts.json";
import type { GameId } from "@raceiq/shared/games/ids";
import { defineHandler, type Emit, type EmitSeverity, type HandlerFrame } from "../types";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

type TyreBucket = "cold" | "normal" | "hot" | "cooking";
const tyreBucket = (temperature: number): TyreBucket =>
  temperature <= 70 ? "cold" : temperature >= 180 ? "cooking" : temperature >= 100 ? "hot" : "normal";

interface TyreState { armed: boolean; previous?: { startLap?: number; bucket?: string } }
const createTyreState = (): TyreState => ({ armed: false });

const fourCornerAverage = (raw: unknown): number | undefined =>
  Array.isArray(raw) && raw.length === 4 && raw.every(finite) ? raw.reduce((a, b) => a + b, 0) / 4 : undefined;

type CoreTyreFrame = HandlerFrame<"timing.lap-number" | "timing.sector.current-index" | "tire.temperature.core", never>;
type SurfaceTyreFrame = HandlerFrame<"timing.lap-number" | "tire.temperature.surface.representative", never>;
type CoreTyreEmit = Emit<"tyre-temperature", "tyres-cold" | "tyres-hot" | "tyres-cooking">;
type SurfaceTyreEmit = Emit<"tyre-temperature", "tyres-cold" | "tyres-hot" | "tyres-cooking" | "tyres-normal">;

const CORE_TYRE_EVIDENCE: TelemetryVariableId[] = ["timing.lap-number", "timing.sector.current-index", "tire.temperature.core"];
const SURFACE_TYRE_EVIDENCE: TelemetryVariableId[] = ["timing.lap-number", "tire.temperature.surface.representative"];
const MIN_LAPS_BETWEEN_CORE_CALLS = 2;
const CORE_MEASUREMENT_SECTOR = 2;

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
  emit: CoreTyreEmit,
): void {
  const lap = freshOk(frame, "timing.lap-number");
  const sector = freshOk(frame, "timing.sector.current-index");
  const temps = fourCornerAverage(freshOk(frame, "tire.temperature.core"));
  const previous = state.previous;
  if (armTyres(state, lap, temps)) return;
  if (!finite(lap) || sector !== CORE_MEASUREMENT_SECTOR || context.pit || !finite(temps)) return;
  observeCoreTyres(state, previous, lap, temps, emit);
}

function observeCoreTyres(state: TyreState, previous: TyreState["previous"], lap: number, temps: number, emit: CoreTyreEmit): void {
  const bucket = tyreBucket(temps);
  state.previous = { startLap: previous?.startLap, bucket };
  if (bucket === "normal" || !coreCallDue(previous, bucket, lap)) return;
  emit(`tyres-${bucket}`, { lap, temperature: temps, sector: CORE_MEASUREMENT_SECTOR }, bucket === "cooking" ? "critical" : "warning", CORE_TYRE_EVIDENCE);
}

const SURFACE_SEVERITY: Record<TyreBucket, EmitSeverity> = { cold: "warning", cooking: "warning", hot: "info", normal: "info" };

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
  emit(`tyres-${bucket}`, { lap, temperature: temps }, SURFACE_SEVERITY[bucket], SURFACE_TYRE_EVIDENCE);
}

export const tyreTemperatureFromCore = defineHandler({
  event: "tyre-temperature", method: "core temperature bucket in sector 2",
  requires: ["timing.lap-number", "timing.sector.current-index", "tire.temperature.core"],
  readiness: ["race.pit-status"],
  optional: [],
  emits: ["tyres-cold", "tyres-hot", "tyres-cooking"],
  createState: createTyreState,
  run: (input, state, emit) => stepCoreTyres(input, state, emit),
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
  emit(hot ? "water-temperature-hot" : "water-temperature-clear", { temperature: temp }, hot ? "critical" : "info", ["engine.coolant-temperature"]);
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
interface DamageZone { reported: number; current: number | null; value: number; pending?: number; since?: number }

const DAMAGE_CONFIRM_MS = 3000;
const WHEEL_DETACHED_PRIORITY = 2;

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

type DamageZones = Record<string, DamageZone>;
interface DamagePick { signal: DamageSignal; priority: number }

const zoneValue = (raw: unknown, index: number | undefined): unknown =>
  index === undefined ? raw : Array.isArray(raw) && raw.length === 4 ? raw[index] : undefined;

const numericValue = (value: unknown): number => typeof value === "boolean" ? Number(value) : finite(value) ? value : 0;

const readZones = <Req extends TelemetryVariableId>(frame: HandlerFrame<Req, never>, signals: readonly DamageSignal[], zones: DamageZones): void => {
  for (const signal of signals) {
    const value = zoneValue(freshOk(frame, signal.semanticId as Req), signal.index);
    const zone = zones[signal.component] ??= { reported: 0, current: null, value: 0 };
    zone.current = damageLevel(signal, value);
    zone.value = numericValue(value);
  }
};

const resetPending = (zone: DamageZone): void => {
  zone.pending = undefined;
  zone.since = undefined;
};

const suppressedBodywork = (signal: DamageSignal, zone: DamageZone, mechanicalDamage: boolean): boolean =>
  signal.kind === "bodywork" && mechanicalDamage && zone.current !== null && zone.current > zone.reported;

const zoneBlocked = (signal: DamageSignal, zones: DamageZones): boolean => {
  const detached = signal.component.endsWith("-tyre-flat") && zones[signal.component.replace("-tyre-flat", "-wheel-detached")]?.current === 1;
  const engineFailure = signal.component === "engine" && (zones["engine-blown"]?.current === 1 || zones["engine-seized"]?.current === 1);
  return detached || engineFailure;
};

const settleZone = (signal: DamageSignal, zones: DamageZones, zone: DamageZone, now: number): boolean => {
  if (zone.current === 0) zone.reported = 0;
  if (zone.current === null || zone.current <= zone.reported || zoneBlocked(signal, zones)) {
    resetPending(zone);
    return false;
  }
  if (zone.pending !== zone.current) {
    zone.pending = zone.current;
    zone.since = now;
  }
  return !(now - zone.since! < DAMAGE_CONFIRM_MS);
};

const confirmZone = (signal: DamageSignal, zones: DamageZones, zone: DamageZone, now: number, mechanicalDamage: boolean): boolean => {
  if (suppressedBodywork(signal, zone, mechanicalDamage)) {
    zone.reported = zone.current!;
    resetPending(zone);
    return false;
  }
  return settleZone(signal, zones, zone, now);
};

const signalPriority = (signal: DamageSignal): number =>
  signal.component.endsWith("-wheel-detached") ? WHEEL_DETACHED_PRIORITY : Number(signal.critical ?? false);

const winsTie = (signal: DamageSignal, zone: DamageZone, other: DamagePick, otherZone: DamageZone): boolean =>
  zone.pending! > otherZone.pending! ||
  (zone.pending === otherZone.pending && signal.kind === "percentage" && other.signal.kind === "percentage" && zone.value > otherZone.value);

const outranks = (signal: DamageSignal, priority: number, zone: DamageZone, pick: DamagePick | undefined, zones: DamageZones): boolean => {
  if (!pick) return true;
  if (priority !== pick.priority) return priority > pick.priority;
  return winsTie(signal, zone, pick, zones[pick.signal.component]!);
};

const selectDamage = (signals: readonly DamageSignal[], zones: DamageZones, now: number): DamagePick | undefined => {
  const mechanicalDamage = signals.some((signal) => signal.kind !== "bodywork" && (zones[signal.component]!.current ?? 0) > 0);
  let pick: DamagePick | undefined;
  for (const signal of signals) {
    const zone = zones[signal.component]!;
    if (!confirmZone(signal, zones, zone, now, mechanicalDamage)) continue;
    const priority = signalPriority(signal);
    if (outranks(signal, priority, zone, pick, zones)) pick = { signal, priority };
  }
  return pick;
};

const reportDamage = (signal: DamageSignal, zones: DamageZones, emit: Emit<"damage-reported", "damage-reported">): void => {
  const zone = zones[signal.component]!;
  zone.reported = zone.pending!;
  resetPending(zone);
  emit("damage-reported", { component: signal.component, level: zone.reported, value: zone.value },
    signal.critical ? "critical" : "warning", [signal.semanticId as TelemetryVariableId]);
};

export function damageReportedFromZones<const Req extends TelemetryVariableId>(game: GameId, requires: readonly Req[]) {
  const signals = damageSignalsByGame(game);
  return defineHandler({
    event: "damage-reported", method: `${game} damage zones`,
    requires, readiness: [], optional: [], gate: "any",
    emits: ["damage-reported"],
    createState: (): DamageZones => ({}),
    run({ frame, sessionTimeMs }, zones, emit) {
      readZones(frame, signals, zones);
      const pick = selectDamage(signals, zones, sessionTimeMs);
      if (pick) reportDamage(pick.signal, zones, emit);
    },
  });
}
