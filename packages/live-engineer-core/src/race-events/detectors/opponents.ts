import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { isCalloutRiskLevel, riskyDriverReason, type LiveGapTrendData, type LiveTrackIncident } from "@raceiq/shared/telemetry/live/gap-trend";
import { toVehicleOffset } from "@raceiq/shared/telemetry/world-frame";
import { isPitStatus } from "../status";
import type { SpotterObservationV1 } from "../contracts";
import { defineHandler, radarEvent, type Emit, type HandlerContext, type Payload, type Variant } from "../types";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const arr = (value: unknown): readonly unknown[] | undefined => Array.isArray(value) ? value : undefined;

export interface OkFrame<Id extends TelemetryVariableId> {
  readonly ok: <T = unknown>(id: Id) => T | undefined;
}

export interface GateContext {
  readonly spectating: boolean;
  readonly pit: boolean;
  readonly caution: boolean;
}

const equalArrays = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((value, index) => equal(value, b[index]));

const equalRecords = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && equal(a[key], b[key]));
};

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

const equalObjects = (a: object, b: object): boolean =>
  Array.isArray(a) || Array.isArray(b)
    ? Array.isArray(a) && Array.isArray(b) && equalArrays(a, b)
    : equalRecords(a as Record<string, unknown>, b as Record<string, unknown>);

const equal = (a: unknown, b: unknown): boolean => Object.is(a, b) || (isObject(a) && isObject(b) && equalObjects(a, b));

type GapDirection = "closing" | "growing";
type GapSide = "ahead" | "behind";
type GapStage = "first" | "still" | "reversed";

const GAP_VARIANTS = {
  ahead: {
    first: { closing: "gap-ahead-closing", growing: "gap-ahead-growing" },
    still: { closing: "gap-ahead-still-closing", growing: "gap-ahead-still-growing" },
    reversed: { closing: "gap-ahead-reversed-closing", growing: "gap-ahead-reversed-growing" },
  },
  behind: {
    first: { closing: "gap-behind-closing", growing: "gap-behind-growing" },
    still: { closing: "gap-behind-still-closing", growing: "gap-behind-still-growing" },
    reversed: { closing: "gap-behind-reversed-closing", growing: "gap-behind-reversed-growing" },
  },
} as const satisfies Record<GapSide, Record<GapStage, Record<GapDirection, Variant<"gap-trend">>>>;

const GAP_TREND_VARIANTS = [
  "gap-ahead-closing", "gap-ahead-growing", "gap-behind-closing", "gap-behind-growing",
  "gap-ahead-still-closing", "gap-ahead-still-growing", "gap-behind-still-closing", "gap-behind-still-growing",
  "gap-ahead-reversed-closing", "gap-ahead-reversed-growing", "gap-behind-reversed-closing", "gap-behind-reversed-growing",
] as const satisfies readonly Variant<"gap-trend">[];

const GAP_SIDES = ["ahead", "behind"] as const;
const MIN_CLOSING_S_PER_LAP = 0.3;
const MIN_CLOSING_S_PER_S = 0.02;
/** Any closer and the driver can already see it. */
const MIN_ANNOUNCED_GAP_AHEAD_S = 1;
const MAX_ANNOUNCED_GAP_AHEAD_S = 600;
const MAX_ANNOUNCED_GAP_BEHIND_S = 5;
const MAX_RISK_CALLOUT_GAP_S = 5;
const FOLLOW_UP_MS = 45_000;
const REVERSAL_MS = 15_000;
const GAP_PROGRESS_MIN_S = 0.25;
const FORGET_NEIGHBOUR_MS = 60_000;

interface SideState { announced: GapDirection | null; announcedAt: number; announcedGap: number; seenAt: number }
interface GapTrendState { observedAt: number; samples: Map<string, SideState> }
const createGapTrendState = (): GapTrendState => ({ observedAt: Number.NEGATIVE_INFINITY, samples: new Map() });

type GapTrendEmit = Emit<"gap-trend", Variant<"gap-trend">>;
type Neighbour = NonNullable<LiveGapTrendData[GapSide]>;

const trendFromRates = (perSecond: number | null, perLap: number | null): GapDirection | null => {
  if (perSecond !== null) {
    if (perSecond >= MIN_CLOSING_S_PER_S) return "closing";
    if (perSecond <= -MIN_CLOSING_S_PER_S) return "growing";
    return null;
  }
  if (perLap === null) return null;
  if (perLap >= MIN_CLOSING_S_PER_LAP) return "closing";
  return perLap <= -MIN_CLOSING_S_PER_LAP ? "growing" : null;
};

const nextStage = (sample: SideState, trend: GapDirection, elapsed: number, gap: number): GapStage | null => {
  if (sample.announced === null) return "first";
  if (sample.announced === trend) {
    if (elapsed < FOLLOW_UP_MS) return null;
    if (trend === "closing") return sample.announcedGap - gap >= GAP_PROGRESS_MIN_S ? "still" : null;
    return gap - sample.announcedGap >= GAP_PROGRESS_MIN_S ? "still" : null;
  }
  return elapsed < REVERSAL_MS ? null : "reversed";
};

const isAnnounceable = (side: GapSide, neighbour: Neighbour): boolean =>
  (neighbour.closingSPerS !== null || neighbour.closingSPerLap !== null) &&
  !(side === "ahead" && neighbour.gapS < MIN_ANNOUNCED_GAP_AHEAD_S) &&
  !(neighbour.gapS > (side === "behind" ? MAX_ANNOUNCED_GAP_BEHIND_S : MAX_ANNOUNCED_GAP_AHEAD_S));

const trackedSample = (state: GapTrendState, side: GapSide, carId: string | null, now: number): SideState => {
  const key = `${side}:${carId ?? "unknown"}`;
  const existing = state.samples.get(key);
  if (existing && now - existing.seenAt < FORGET_NEIGHBOUR_MS) {
    existing.seenAt = now;
    return existing;
  }
  const sample: SideState = { announced: null, announcedAt: Number.NEGATIVE_INFINITY, announcedGap: 0, seenAt: now };
  state.samples.set(key, sample);
  return sample;
};

/** Empty while RaceIQ does not read the standings from the screen. */
const boardDriverOf = (boardDrivers: LiveGapTrendData["boardDrivers"], side: GapSide): { boardName?: string | null; boardNumber?: string | null } => {
  if (!boardDrivers) return {};
  const driver = boardDrivers[side];
  return { boardName: driver && "name" in driver ? driver.name : null, boardNumber: driver && "number" in driver ? driver.number : null };
};

const rivalNameOf = (boardDrivers: LiveGapTrendData["boardDrivers"], side: GapSide, { driverName }: Neighbour): { driverName?: string; boardName?: string | null; boardNumber?: string | null } =>
  boardDrivers || !driverName ? boardDriverOf(boardDrivers, side) : { driverName };

const announceSide = (
  side: GapSide,
  neighbour: Neighbour,
  { riskyCars, boardDrivers }: LiveGapTrendData,
  now: number,
  evidence: readonly TelemetryVariableId[],
  state: GapTrendState,
  emit: GapTrendEmit,
): void => {
  const sample = trackedSample(state, side, neighbour.carId, now);
  const perSecond = neighbour.closingSPerS;
  const perLap = neighbour.closingSPerLap;
  const trend = trendFromRates(perSecond, perLap);
  if (!trend) return;
  const stage = nextStage(sample, trend, now - sample.announcedAt, neighbour.gapS);
  if (!stage) return;
  sample.announced = trend;
  sample.announcedAt = now;
  sample.announcedGap = neighbour.gapS;
  const car = neighbour.carId === null ? Number.NaN : Number(neighbour.carId);
  const found = neighbour.carId === null ? undefined : riskyCars.find((candidate) => candidate.carId === neighbour.carId);
  const risky = found && isCalloutRiskLevel(found.level) && neighbour.gapS <= MAX_RISK_CALLOUT_GAP_S ? { ...found, level: found.level } : undefined;
  emit(
    GAP_VARIANTS[side][stage][trend],
    { competitorIndex: Number.isFinite(car) ? car : null, gapSeconds: neighbour.gapS, closingSPerLap: perLap, closingSPerS: perSecond, riskReason: risky ? riskyDriverReason(risky) : null, riskLevel: risky ? risky.level : null, ...rivalNameOf(boardDrivers, side, neighbour) },
    evidence,
    `${side}:${neighbour.carId ?? "unknown"}`,
  );
};

function runGapTrend(
  open: boolean,
  now: number,
  context: HandlerContext<"gap-trend">,
  evidence: readonly TelemetryVariableId[],
  state: GapTrendState,
  emit: GapTrendEmit,
): void {
  const gapTrend = context.gapTrend;
  if (!finite(now)) return;
  if (now < state.observedAt) state.samples.clear();
  state.observedAt = now;
  if (!gapTrend || !open) return;
  for (const side of GAP_SIDES) {
    const neighbour = gapTrend[side];
    if (!neighbour) continue;
    if (isAnnounceable(side, neighbour)) announceSide(side, neighbour, gapTrend, now, evidence, state, emit);
    else trackedSample(state, side, neighbour.carId, now);
  }
}

const BATTLE_MIN_NEAREST_GAP_S = 3;
const BATTLE_MAX_NEAREST_GAP_S = 10;
const BATTLE_MAX_SPREAD_S = 1;
const BATTLE_DISSOLVED_SPREAD_S = 1.5;
const BATTLE_SUSTAIN_MS = 5_000;
const BATTLE_REARM_MS = 20_000;
const BATTLE_COOLDOWN_MS = 90_000;

interface BattleAheadState {
  observedAt: number;
  since?: number;
  dissolvedSince?: number;
  rearmed: boolean;
  announcedDistant: boolean;
  announcedAt: number;
}
const createBattleAheadState = (): BattleAheadState =>
  ({ observedAt: Number.NEGATIVE_INFINITY, rearmed: true, announcedDistant: false, announcedAt: Number.NEGATIVE_INFINITY });

const resetBattle = (state: BattleAheadState): void => {
  delete state.since;
  delete state.dissolvedSince;
  state.rearmed = true;
  state.announcedDistant = false;
  state.announcedAt = Number.NEGATIVE_INFINITY;
};

type BattleAheadEmit = Emit<"battle-ahead", "battle-ahead">;

const trackDissolve = (state: BattleAheadState, spread: number, now: number): void => {
  if (spread > BATTLE_DISSOLVED_SPREAD_S) {
    state.dissolvedSince ??= now;
    if (now - state.dissolvedSince >= BATTLE_REARM_MS) state.rearmed = true;
  } else delete state.dissolvedSince;
};

const battleDue = (state: BattleAheadState, nearest: AheadCar, now: number, since: number): boolean => {
  const cameWithinRange = state.announcedDistant && nearest.gapS <= BATTLE_MAX_NEAREST_GAP_S;
  return (state.rearmed || cameWithinRange) && now - since >= BATTLE_SUSTAIN_MS && now - state.announcedAt >= BATTLE_COOLDOWN_MS;
};

type AheadCar = LiveGapTrendData["carsAhead"][number];

const spreadOf = (first: AheadCar | undefined, second: AheadCar | undefined): number =>
  first && second ? second.gapS - first.gapS : Number.POSITIVE_INFINITY;

const announceBattle = (
  cars: LiveGapTrendData["carsAhead"],
  first: AheadCar,
  second: AheadCar,
  now: number,
  evidence: readonly TelemetryVariableId[],
  state: BattleAheadState,
  emit: BattleAheadEmit,
): void => {
  state.rearmed = false;
  state.announcedDistant = first.gapS > BATTLE_MAX_NEAREST_GAP_S;
  state.announcedAt = now;
  if (state.announcedDistant) {
    emit("battle-ahead", { distant: true, gapSeconds: first.gapS }, evidence, "battle-ahead");
    return;
  }
  const third = cars[2];
  const carCount = third && third.gapS - second.gapS <= BATTLE_MAX_SPREAD_S ? 3 : 2;
  emit("battle-ahead", { carCount, gapSeconds: first.gapS }, evidence, "battle-ahead");
};

const observeBattle = (
  cars: LiveGapTrendData["carsAhead"],
  now: number,
  evidence: readonly TelemetryVariableId[],
  state: BattleAheadState,
  emit: BattleAheadEmit,
): void => {
  const first = cars[0];
  const second = cars[1];
  const spread = spreadOf(first, second);
  trackDissolve(state, spread, now);
  if (!first || !second || first.gapS < BATTLE_MIN_NEAREST_GAP_S || spread > BATTLE_MAX_SPREAD_S) {
    delete state.since;
    return;
  }
  if (battleDue(state, first, now, (state.since ??= now))) announceBattle(cars, first, second, now, evidence, state, emit);
};

function runBattleAhead(
  open: boolean,
  now: number,
  context: HandlerContext<"battle-ahead">,
  evidence: readonly TelemetryVariableId[],
  state: BattleAheadState,
  emit: BattleAheadEmit,
): void {
  const gapTrend = context.gapTrend;
  if (!gapTrend || !finite(now) || !open) {
    delete state.since;
    return;
  }
  if (now < state.observedAt) resetBattle(state);
  state.observedAt = now;
  observeBattle(gapTrend.carsAhead, now, evidence, state, emit);
}

type IncidentKind = LiveTrackIncident["kind"];
interface IncidentState {
  observedAt: number;
  announced: Map<string, IncidentKind>;
  lastCallAt: number;
}
const createIncidentState = (): IncidentState => ({
  observedAt: Number.NEGATIVE_INFINITY, announced: new Map(),
  lastCallAt: Number.NEGATIVE_INFINITY,
});

const INCIDENT_MIN_PLAYER_SPEED_MPS = 5;
const INCIDENT_MIN_SPACING_MS = 8_000;
const INCIDENT_CALLOUT_MAX_DISTANCE_M = 500;
/** Long enough for the stopped-car call, which says where to go, to come first when it is the same car. */
const CRASH_SETTLE_MS = 1_000;
const INCIDENT_EVIDENCE = ["motion.competitor.position-x", "motion.competitor.position-z"] as const;
const INCIDENT_VARIANTS = { crash: "incident-crash", pileup: "incident-pileup" } as const;

export const INCIDENT_CRASH_ONLY = ["incident-crash"] as const;
export const INCIDENT_CRASH_AND_PILEUP = ["incident-crash", "incident-pileup"] as const;

type IncidentEmit = Emit<"incident", Variant<"incident">>;

interface IncidentCandidate { incident: LiveTrackIncident; distanceM: number }

const resetIncidentState = (state: IncidentState): void => {
  state.announced.clear();
  state.lastCallAt = Number.NEGATIVE_INFINITY;
};

const pruneIncidents = (state: IncidentState, incidents: readonly LiveTrackIncident[]): void => {
  for (const id of state.announced.keys()) if (!incidents.some(incident => incident.id === id)) state.announced.delete(id);
};

const callable = (state: IncidentState, incident: LiveTrackIncident, now: number): boolean => {
  if (incident.kind === "crash") return !state.announced.has(incident.id) && now - incident.startedAtMs >= CRASH_SETTLE_MS;
  return state.announced.get(incident.id) !== "pileup";
};

const closer = (candidate: IncidentCandidate | undefined, incident: LiveTrackIncident, distanceM: number): boolean =>
  !candidate || distanceM < candidate.distanceM || (distanceM === candidate.distanceM && incident.kind === "pileup" && candidate.incident.kind === "crash");

const nextIncident = (
  state: IncidentState,
  incidents: readonly LiveTrackIncident[],
  pileups: boolean,
  now: number,
): IncidentCandidate | undefined => {
  let best: IncidentCandidate | undefined;
  for (const incident of incidents) {
    if ((incident.kind === "pileup" && !pileups) || !callable(state, incident, now)) continue;
    const distanceM = incident.distanceM;
    if (distanceM === null || distanceM <= 0 || distanceM > INCIDENT_CALLOUT_MAX_DISTANCE_M) continue;
    if (closer(best, incident, distanceM)) best = { incident, distanceM };
  }
  return best;
};

const announceIncident = ({ incident }: IncidentCandidate, state: IncidentState, now: number, emit: IncidentEmit): void => {
  state.announced.set(incident.id, incident.kind);
  state.lastCallAt = now;
  emit(
    INCIDENT_VARIANTS[incident.kind],
    {
      carCount: incident.carCount, corner: incident.cornerLabel, afterCorner: incident.afterCorner, ahead: true,
      ...(incident.onTrack === null ? {} : { onTrack: incident.onTrack, clearSide: incident.clearSide }),
    },
    INCIDENT_EVIDENCE,
    `incident:${incident.id}`,
  );
};

function runIncidents(
  open: boolean,
  now: number,
  context: HandlerContext<"incident">,
  state: IncidentState,
  emit: IncidentEmit,
  pileups: boolean,
): void {
  const incidents = context.gapTrend?.incidents;
  if (!finite(now) || !incidents || !open) return;
  if (now < state.observedAt) resetIncidentState(state);
  state.observedAt = now;
  pruneIncidents(state, incidents);
  if (now - state.lastCallAt < INCIDENT_MIN_SPACING_MS) return;
  const next = nextIncident(state, incidents, pileups, now);
  if (next) announceIncident(next, state, now, emit);
}

type HazardKind = "stopped" | "slow";
interface HazardState {
  observedAt: number;
  calls: Map<string, { kind: HazardKind; at: number }>;
  lastSlowCallAt: number;
}
const createHazardState = (): HazardState =>
  ({ observedAt: Number.NEGATIVE_INFINITY, calls: new Map(), lastSlowCallAt: Number.NEGATIVE_INFINITY });

const HAZARD_MIN_PLAYER_SPEED_MPS = 20;
const HAZARD_LOOKAHEAD_S = 8;
const SLOW_CAR_SIDE_RANGE_M = 250;
/** Slow and stopped cars get the same words, so a slow car that stops right after its call is not called again. */
const STOPPED_AFTER_SLOW_MS = 5_000;
const HAZARD_COOLDOWN_MS = 30_000;
const HAZARD_EVIDENCE = ["motion.speed", "motion.competitor.position-x", "motion.competitor.position-z"] as const;

type HazardEmit = Emit<"hazard", Variant<"hazard">>;

type TrafficAhead = LiveGapTrendData["trafficAhead"];

const hazardWithinLookahead = (speedMps: number, car: TrafficAhead[number]): boolean => {
  const closingMps = speedMps - (car.kind === "slow" ? car.speedMps : 0);
  return closingMps > 0 && car.distanceM / closingMps <= HAZARD_LOOKAHEAD_S;
};

const nearbyHazards = (traffic: TrafficAhead, speedMps: number): { kind: HazardKind; cars: TrafficAhead } => {
  const nearby = traffic.filter(car => hazardWithinLookahead(speedMps, car));
  const stopped = nearby.filter(car => car.kind === "stopped");
  if (stopped.length) return { kind: "stopped", cars: stopped };
  return { kind: "slow", cars: nearby.filter(car => car.kind === "slow") };
};

const hazardDue = (state: HazardState, cars: TrafficAhead, kind: HazardKind, now: number): boolean =>
  cars.some(car => {
    const last = state.calls.get(car.carId ?? "unknown");
    return !last || now - last.at >= HAZARD_COOLDOWN_MS || (last.kind === "slow" && kind === "stopped" && (now - last.at >= STOPPED_AFTER_SLOW_MS || car.clearSide === "none"));
  });

const hazardGapTrend = (speed: unknown, open: boolean, now: number, context: HandlerContext<"hazard">) =>
  finite(now) && finite(speed) && speed >= HAZARD_MIN_PLAYER_SPEED_MPS && open ? context.gapTrend : undefined;

const slowCallSuppressed = (state: HazardState, kind: HazardKind, now: number): boolean => {
  if (kind !== "slow") return false;
  if (now - state.lastSlowCallAt < HAZARD_COOLDOWN_MS) return true;
  state.lastSlowCallAt = now;
  return false;
};

const syncHazardClock = (state: HazardState, now: number): void => {
  if (now < state.observedAt) { state.calls.clear(); state.lastSlowCallAt = Number.NEGATIVE_INFINITY; }
  state.observedAt = now;
};

function runHazards(
  speed: unknown,
  open: boolean,
  now: number,
  context: HandlerContext<"hazard">,
  state: HazardState,
  emit: HazardEmit,
): void {
  const gapTrend = hazardGapTrend(speed, open, now, context);
  if (!gapTrend || !finite(speed)) return;
  syncHazardClock(state, now);
  const { kind, cars } = nearbyHazards(gapTrend.trafficAhead, speed);
  const nearest = cars[0];
  if (!nearest || !hazardDue(state, cars, kind, now)) return;
  for (const car of cars) state.calls.set(car.carId ?? "unknown", { kind, at: now });
  if (slowCallSuppressed(state, kind, now)) return;
  emit(
    kind === "stopped" ? "hazard-stopped-ahead" : "hazard-slow-ahead",
    {
      carCount: cars.length, distanceM: nearest.distanceM,
      ...(kind === "stopped" && nearest.side !== null
        ? { side: nearest.side, blocking: nearest.blocking, coverage: nearest.coverage, clearSide: nearest.clearSide }
        : {}),
      ...(kind === "slow" && cars.length === 1 && nearest.side !== null && nearest.distanceM <= SLOW_CAR_SIDE_RANGE_M ? { side: nearest.side } : {}),
    },
    HAZARD_EVIDENCE,
    `hazard:${nearest.carId ?? "unknown"}`,
  );
}

const OPPONENT_LAP_EVIDENCE = ["race.competitor.car-index", "race.competitor.laps-complete"] as const;

interface LapRise { competitorIndex: number; lap: number }

const lapRise = (laps: Map<number, number>, car: unknown, lap: unknown): LapRise | undefined => {
  if (!finite(car) || !finite(lap)) return undefined;
  const prior = laps.get(car);
  laps.set(car, lap);
  return prior !== undefined && lap > prior ? { competitorIndex: car, lap } : undefined;
};

export const opponentLaps = defineHandler({
  event: "opponent-lap-completed", method: "competitor lap count rises",
  requires: ["race.competitor.car-index", "race.competitor.laps-complete"], readiness: [], optional: [],
  emits: ["opponent-lap-completed"],
  createState: () => ({ laps: new Map<number, number>() }),
  run({ frame }, state, emit) {
    const cars = arr(frame.ok("race.competitor.car-index"));
    const laps = arr(frame.ok("race.competitor.laps-complete"));
    if (!cars || !laps || cars.length !== laps.length || cars.length > 64) return;
    cars.forEach((car, i) => {
      const rise = lapRise(state.laps, car, laps[i]);
      if (rise) emit("opponent-lap-completed", rise, OPPONENT_LAP_EVIDENCE);
    });
  },
});

const MULTICLASS_RANGE_M = 25;
const FASTER_CLASS_WARN_S = 3;
const FASTER_CLASS_HOLD_S = 4.5;
const FASTER_CLASS_LATERAL_M = 30;
const CLASS_NAMES_BY_PACE = ["HYPER", "LMP2", "LMP3", "GTE", "GT3"] as const;
const MULTICLASS_IDS = [
  "identity.player-car-class-id", "motion.position-x", "motion.position-z", "race.competitor.car-index",
  "race.competitor.connected", "race.competitor.pit-status", "race.competitor.car-class-id",
  "motion.competitor.position-x", "motion.competitor.position-z",
] as const;

interface MulticlassState { latched: Set<number>; distances: Map<number, number> }
type MulticlassEmit = Emit<"multiclass-traffic", "multiclass-traffic">;

interface MulticlassColumns {
  classes: readonly unknown[]; cars: readonly unknown[]; pits: readonly unknown[];
  xs: readonly unknown[]; zs: readonly unknown[]; connected?: readonly unknown[];
}
interface MulticlassScan extends MulticlassColumns {
  cls: string; px: number; pz: number; evidence: readonly TelemetryVariableId[];
  playerRow?: { yaw: number; speeds?: readonly unknown[]; yaws?: readonly unknown[] };
}
interface MulticlassRival { car: number; distance: number; behind: boolean; faster: boolean; alongsideRangeM: number; warnRangeM: number; holdRangeM: number }

const columnsAligned = (columns: MulticlassColumns): boolean =>
  columns.classes.length <= 64 && Object.values(columns).every(column => column.length === columns.classes.length);

const COLUMN_IDS = {
  classes: "race.competitor.car-class-id", cars: "race.competitor.car-index", connected: "race.competitor.connected",
  pits: "race.competitor.pit-status", xs: "motion.competitor.position-x", zs: "motion.competitor.position-z",
} as const;

const readColumns = (frame: OkFrame<(typeof MULTICLASS_IDS)[number]>): Required<MulticlassColumns> | undefined => {
  const columns: Partial<MulticlassColumns> = {};
  for (const key of Object.keys(COLUMN_IDS) as (keyof typeof COLUMN_IDS)[]) {
    const column = arr(frame.ok(COLUMN_IDS[key]));
    if (!column) return undefined;
    columns[key] = column;
  }
  return columns as Required<MulticlassColumns>;
};

const readMulticlass = (frame: OkFrame<(typeof MULTICLASS_IDS)[number]>): MulticlassScan | undefined => {
  const cls = frame.ok("identity.player-car-class-id");
  const px = frame.ok("motion.position-x");
  const pz = frame.ok("motion.position-z");
  if (typeof cls !== "string" || !finite(px) || !finite(pz)) return undefined;
  const columns = readColumns(frame);
  return columns && columnsAligned(columns) ? { cls, px, pz, evidence: MULTICLASS_IDS, ...columns } : undefined;
};

const PLAYER_ROW_MULTICLASS_IDS = [
  "identity.player-car-index", "motion.position-x", "motion.position-z", "race.competitor.car-index",
  "race.competitor.in-pits", "race.competitor.car-class-id", "motion.competitor.position-x", "motion.competitor.position-z", "motion.yaw",
] as const;

const FASTER_CLASS_IDS = ["motion.competitor.speed", "motion.competitor.yaw"] as const;

const knownClass = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

const classPaceRank = (cls: string): number => {
  const name = cls.toUpperCase();
  return CLASS_NAMES_BY_PACE.findIndex(known => name.includes(known));
};

const isFasterClass = (rival: string, player: string): boolean => {
  const rivalRank = classPaceRank(rival);
  return rivalRank >= 0 && rivalRank < classPaceRank(player);
};

const readPlayerRowMulticlass = (frame: OkFrame<(typeof PLAYER_ROW_MULTICLASS_IDS)[number] | (typeof FASTER_CLASS_IDS)[number]>): MulticlassScan | undefined => {
  const player = frame.ok("identity.player-car-index");
  const px = frame.ok("motion.position-x");
  const pz = frame.ok("motion.position-z");
  const yaw = frame.ok("motion.yaw");
  const classes = arr(frame.ok("race.competitor.car-class-id"));
  const cars = arr(frame.ok("race.competitor.car-index"));
  const pits = arr(frame.ok("race.competitor.in-pits"));
  const xs = arr(frame.ok("motion.competitor.position-x"));
  const zs = arr(frame.ok("motion.competitor.position-z"));
  if (!finite(player) || !finite(px) || !finite(pz) || !finite(yaw) || !classes || !cars || !pits || !xs || !zs) return undefined;
  const columns = { classes, cars, pits, xs, zs };
  if (!columnsAligned(columns)) return undefined;
  const cls = classes[cars.indexOf(player)];
  if (!knownClass(cls)) return undefined;
  const speeds = arr(frame.ok("motion.competitor.speed"));
  const yaws = arr(frame.ok("motion.competitor.yaw"));
  return { cls, px, pz, evidence: PLAYER_ROW_MULTICLASS_IDS, playerRow: { yaw, speeds, yaws }, ...columns };
};

const readRival = (scan: MulticlassScan, i: number): MulticlassRival | undefined => {
  const competitorClass = scan.classes[i];
  const car = scan.cars[i];
  const x = scan.xs[i];
  const z = scan.zs[i];
  if (typeof competitorClass !== "string" || (scan.playerRow && (!knownClass(competitorClass) || scan.pits[i] !== false)) || competitorClass === scan.cls || !finite(car) || (scan.connected && scan.connected[i] !== true) || !finite(x) || !finite(z) || isPitStatus(scan.pits[i])) return undefined;
  const dx = x - scan.px;
  const dz = z - scan.pz;
  const rival = { car, distance: Math.hypot(dx, dz), behind: false, faster: false, alongsideRangeM: 0, warnRangeM: MULTICLASS_RANGE_M, holdRangeM: MULTICLASS_RANGE_M };
  if (!scan.playerRow) return rival;
  const { yaw, speeds, yaws } = scan.playerRow;
  const offset = toVehicleOffset(dx, dz, { x: Math.sin(yaw), z: Math.cos(yaw) });
  rival.behind = offset.forwardM < 0;
  rival.faster = isFasterClass(competitorClass, scan.cls);
  const speed = speeds?.[i];
  const rivalYaw = yaws?.[i];
  if (!rival.faster || !finite(speed) || !finite(rivalYaw)) return rival;
  rival.holdRangeM = Math.max(MULTICLASS_RANGE_M, speed * FASTER_CLASS_HOLD_S);
  const sameStretch = Math.abs(offset.rightM) <= FASTER_CLASS_LATERAL_M && Math.cos(rivalYaw - yaw) > 0;
  if (rival.behind && sameStretch) rival.warnRangeM = Math.max(MULTICLASS_RANGE_M, speed * FASTER_CLASS_WARN_S);
  return rival;
};

const rivalStatus = (state: MulticlassState, rival: MulticlassRival, previousDistance: number | undefined): "far" | "held" | "closing" => {
  if (state.latched.has(rival.car)) return rival.distance <= rival.holdRangeM ? "held" : "far";
  if (rival.distance < rival.alongsideRangeM) return "held";
  if (rival.distance > rival.warnRangeM) return "far";
  return previousDistance !== undefined && rival.distance < previousDistance ? "closing" : "far";
};

const trackRivals = (
  count: number,
  read: (row: number) => MulticlassRival | undefined,
  state: MulticlassState,
  announce: (rival: MulticlassRival) => boolean,
): void => {
  const latched = new Set<number>();
  const distances = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const rival = read(i);
    if (!rival) continue;
    const previousDistance = state.distances.get(rival.car);
    distances.set(rival.car, rival.distance);
    const status = rivalStatus(state, rival, previousDistance);
    if (status === "far") continue;
    if (status === "held" || announce(rival)) latched.add(rival.car);
  }
  state.latched = latched;
  state.distances = distances;
};

const emitMulticlass = (rival: MulticlassRival, evidence: readonly TelemetryVariableId[], emit: MulticlassEmit): void => {
  const direction = rival.behind ? { behind: true as const, ...(rival.faster ? { faster: true as const } : {}) } : {};
  emit("multiclass-traffic", { competitorIndex: rival.car, ...direction }, evidence, String(rival.car));
};

const scanMulticlass = (scan: MulticlassScan, state: MulticlassState, emit: MulticlassEmit): void =>
  trackRivals(scan.classes.length, row => readRival(scan, row), state, rival => {
    emitMulticlass(rival, scan.evidence, emit);
    return true;
  });

const MULTICLASS_HANDLER = {
  event: "multiclass-traffic", method: "different-class car closes within 25 m",
  readiness: [], optional: [],
  emits: ["multiclass-traffic"],
  createState: (): MulticlassState => ({ latched: new Set<number>(), distances: new Map<number, number>() }),
} as const;

export const multiclassTraffic = defineHandler({
  ...MULTICLASS_HANDLER,
  requires: MULTICLASS_IDS,
  run({ frame }, state, emit) {
    const scan = readMulticlass(frame);
    if (scan) scanMulticlass(scan, state, emit);
  },
});

export const playerRowMulticlassTraffic = (
  traffic: TrafficGate<"race.on-pit-road">,
) => defineHandler({
  ...MULTICLASS_HANDLER,
  method: "different-class car closes within 25 m, or a faster-class car behind closes within three seconds",
  requires: [...PLAYER_ROW_MULTICLASS_IDS, "race.on-pit-road"],
  optional: FASTER_CLASS_IDS,
  run({ frame, context }, state, emit) {
    if (!traffic(frame, context)) {
      state.latched.clear();
      state.distances.clear();
      return;
    }
    const scan = readPlayerRowMulticlass(frame);
    if (scan) scanMulticlass(scan, state, emit);
  },
});

const CLASS_WARN_S = 15;
const CLASS_WARN_MARGIN_M = 10;
const CLASS_WARN_MIN_M = 100;
const CLASS_WARN_MAX_LAP_SHARE = 0.25;
const CLASS_HOLD_FACTOR = 1.5;
const CLASS_ALONGSIDE_M = 15;
const CLASS_CALL_SPACING_MS = 30_000;
const LAP_DISTANCE_MULTICLASS_IDS = [
  "identity.player-car-index", "timing.lap-fraction", "timing.track-length", "race.competitor.car-index", "race.competitor.car-class-id",
  "race.competitor.pit-status", "race.competitor.track-location", "timing.competitor.best-lap-time", "timing.competitor.lap-fraction",
] as const;

interface LapDistanceScan {
  player: number; cls: string; fraction: number; trackLengthM: number; playerSpeed: number;
  bestLaps: ReadonlyMap<string, number>;
  cars: readonly unknown[]; classes: readonly unknown[]; pits: readonly unknown[]; locations: readonly unknown[];
  fractionsByCarIndex: readonly unknown[];
}

const isLapFraction = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;

const bestLapByClass = (classes: readonly unknown[], laps: readonly unknown[]): Map<string, number> => {
  const best = new Map<string, number>();
  for (let i = 0; i < classes.length; i++) {
    const cls = classes[i];
    const lap = laps[i];
    if (!knownClass(cls) || !finite(lap) || lap <= 0) continue;
    const known = best.get(cls);
    if (known === undefined || lap < known) best.set(cls, lap);
  }
  return best;
};

type LapDistanceFrame = OkFrame<(typeof LAP_DISTANCE_MULTICLASS_IDS)[number]>;

const rosterAligned = (rows: number, classes: readonly unknown[], pits: readonly unknown[], locations: readonly unknown[], laps: readonly unknown[]): boolean =>
  rows <= 64 && classes.length === rows && pits.length === rows && locations.length === rows && laps.length === rows;

// Without the player's class pace no rival can be ranked, but the scan still runs so stale latches are dropped.
const classSpeed = (trackLengthM: number, bestLap: number | undefined): number =>
  bestLap === undefined ? Number.NaN : trackLengthM / bestLap;

const scanLapDistanceRoster = (frame: LapDistanceFrame, player: number, fraction: number, trackLengthM: number): LapDistanceScan | undefined => {
  const cars = arr(frame.ok("race.competitor.car-index"));
  const classes = arr(frame.ok("race.competitor.car-class-id"));
  const pits = arr(frame.ok("race.competitor.pit-status"));
  const locations = arr(frame.ok("race.competitor.track-location"));
  const laps = arr(frame.ok("timing.competitor.best-lap-time"));
  const fractionsByCarIndex = arr(frame.ok("timing.competitor.lap-fraction"));
  if (!cars || !classes || !pits || !locations || !laps || !fractionsByCarIndex) return undefined;
  if (!rosterAligned(cars.length, classes, pits, locations, laps)) return undefined;
  const cls = classes[cars.indexOf(player)];
  if (!knownClass(cls)) return undefined;
  const bestLaps = bestLapByClass(classes, laps);
  const playerSpeed = classSpeed(trackLengthM, bestLaps.get(cls));
  return { player, cls, fraction, trackLengthM, playerSpeed, bestLaps, cars, classes, pits, locations, fractionsByCarIndex };
};

const readLapDistanceScan = (frame: LapDistanceFrame): LapDistanceScan | undefined => {
  const player = frame.ok("identity.player-car-index");
  const fraction = frame.ok("timing.lap-fraction");
  const trackLengthM = frame.ok("timing.track-length");
  if (!finite(player) || !isLapFraction(fraction) || !finite(trackLengthM) || trackLengthM <= 0) return undefined;
  return scanLapDistanceRoster(frame, player, fraction, trackLengthM);
};

const signedLapDistance = (rivalFraction: number, playerFraction: number, trackLengthM: number): number => {
  const laps = rivalFraction - playerFraction;
  return (laps - Math.round(laps)) * trackLengthM;
};

const rivalOnTrack = (scan: LapDistanceScan, row: number): boolean => {
  const location = scan.locations[row];
  return scan.pits[row] === "out" && location !== "not-in-world" && location !== "pit-stall";
};

const rateLapDistanceRival = (scan: LapDistanceScan, car: number, fraction: number, bestLap: number): MulticlassRival | undefined => {
  const speedDifference = scan.trackLengthM / bestLap - scan.playerSpeed;
  if (!finite(speedDifference) || speedDifference === 0) return undefined;
  const separation = signedLapDistance(fraction, scan.fraction, scan.trackLengthM);
  const behind = separation < 0;
  const faster = speedDifference > 0;
  const zoneM = Math.min(
    Math.max(CLASS_WARN_MIN_M, CLASS_WARN_S * Math.abs(speedDifference) + CLASS_WARN_MARGIN_M),
    scan.trackLengthM * CLASS_WARN_MAX_LAP_SHARE,
  );
  return {
    car, distance: Math.abs(separation), behind, faster,
    alongsideRangeM: CLASS_ALONGSIDE_M, warnRangeM: behind === faster ? zoneM : 0, holdRangeM: zoneM * CLASS_HOLD_FACTOR,
  };
};

const readLapDistanceRival = (scan: LapDistanceScan, row: number): MulticlassRival | undefined => {
  const car = scan.cars[row];
  const cls = scan.classes[row];
  if (!index(car) || car === scan.player || !knownClass(cls) || cls === scan.cls) return undefined;
  if (!rivalOnTrack(scan, row)) return undefined;
  const fraction = scan.fractionsByCarIndex[car];
  const bestLap = scan.bestLaps.get(cls);
  if (!isLapFraction(fraction) || bestLap === undefined) return undefined;
  return rateLapDistanceRival(scan, car, fraction, bestLap);
};

interface LapDistanceMulticlassState extends MulticlassState { calledAt: Record<GapSide, number> }

const callDue = (state: LapDistanceMulticlassState, side: GapSide, now: number): boolean => {
  const elapsed = now - state.calledAt[side];
  return elapsed < 0 || elapsed >= CLASS_CALL_SPACING_MS;
};

export const lapDistanceMulticlassTraffic = (
  traffic: TrafficGate<"session.session-state" | "race.on-pit-road" | "race.is-race-on">,
) => defineHandler({
  ...MULTICLASS_HANDLER,
  method: "faster-class car behind or slower-class car ahead closes within 15 seconds of class pace difference, by lap distance",
  requires: [...LAP_DISTANCE_MULTICLASS_IDS, "session.session-state", "race.on-pit-road", "race.is-race-on"],
  createState: (): LapDistanceMulticlassState => ({
    ...MULTICLASS_HANDLER.createState(), calledAt: { ahead: Number.NEGATIVE_INFINITY, behind: Number.NEGATIVE_INFINITY },
  }),
  run({ frame, context, sessionTimeMs }, state, emit) {
    if (!finite(sessionTimeMs)) return;
    if (!traffic(frame, context)) {
      state.latched.clear();
      state.distances.clear();
      return;
    }
    const scan = readLapDistanceScan(frame);
    if (!scan) return;
    trackRivals(scan.cars.length, row => readLapDistanceRival(scan, row), state, rival => {
      const side = rival.behind ? "behind" : "ahead";
      if (!callDue(state, side, sessionTimeMs)) return false;
      state.calledAt[side] = sessionTimeMs;
      emitMulticlass(rival, LAP_DISTANCE_MULTICLASS_IDS, emit);
      return true;
    });
  },
});

const DRIVER_EVIDENCE = ["race.competitor.car-index", "race.competitor.driver-id", "race.competitor.connected"] as const;
const index = (value: unknown): value is number => finite(value) && Number.isInteger(value) && value >= 0;

const validIdentities = (cars: readonly unknown[], drivers: readonly unknown[]): boolean => {
  const seen = new Set<number>();
  return cars.every((car, i) => {
    const driver = drivers[i];
    if (!index(car) || seen.has(car) || typeof driver !== "string" || !driver.trim()) return false;
    seen.add(car);
    return true;
  });
};

const roster = (
  frame: OkFrame<"race.competitor.car-index" | "race.competitor.driver-id">,
  columns: readonly (readonly unknown[] | undefined)[],
): { cars: readonly number[]; drivers: readonly string[] } | null => {
  const cars = arr(frame.ok("race.competitor.car-index"));
  const drivers = arr(frame.ok("race.competitor.driver-id"));
  if (!cars || !drivers || !cars.length || cars.length > 64 || drivers.length !== cars.length ||
      !columns.every(column => column?.length === cars.length)) return null;
  return validIdentities(cars, drivers) ? { cars: cars as readonly number[], drivers: drivers as readonly string[] } : null;
};

type DriverEmit = Emit<"driver-changed", "driver-changed">;

const trackDrivers = (
  identity: { cars: readonly number[]; drivers: readonly string[] },
  connected: readonly unknown[] | undefined,
  previous: Map<number, string> | undefined,
  emit: DriverEmit,
): Map<number, string> => {
  const drivers = new Map<number, string>();
  for (let i = 0; i < identity.cars.length; i++) {
    if (connected?.[i] !== true) continue;
    const car = identity.cars[i]!;
    const driver = identity.drivers[i]!;
    const prior = previous?.get(car);
    drivers.set(car, driver);
    if (prior === undefined || prior === driver) continue;
    emit("driver-changed", { competitorIndex: car, previousDriverId: prior, driverId: driver }, DRIVER_EVIDENCE, String(car));
  }
  return drivers;
};

export const driverSwaps = defineHandler({
  event: "driver-changed", method: "connected car's driver id changes",
  requires: ["race.competitor.car-index", "race.competitor.driver-id", "race.competitor.connected"],
  readiness: [], optional: [],
  emits: ["driver-changed"],
  createState: () => ({ armed: false, observedAt: Number.NEGATIVE_INFINITY, drivers: undefined as Map<number, string> | undefined }),
  run({ frame, sessionTimeMs }, state, emit) {
    const connected = arr(frame.ok("race.competitor.connected"));
    const identity = roster(frame, [connected]);
    if (!identity || !finite(sessionTimeMs)) {
      state.armed = false;
      state.drivers = undefined;
      return;
    }
    const previous = state.armed && sessionTimeMs >= state.observedAt ? state.drivers : undefined;
    state.drivers = trackDrivers(identity, connected, previous, emit);
    state.armed = true;
    state.observedAt = sessionTimeMs;
  },
});

type SpotterScalar = Payload<"proximity-spotter", "spotter-position">["previous"];

interface OverlapState { polls: number; last: SpotterObservationV1 }
const createOverlapState = (): OverlapState => ({ polls: 0, last: { kind: "sides", left: [], right: [], reset: false } });
const sameIds = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((id, index) => id === b[index]);

function stepOverlap(observation: SpotterObservationV1 | null | undefined, state: OverlapState, emit: Emit<"proximity-spotter", "spotter-overlap">): void {
  if (!observation || (observation.kind === "none" && !observation.reset)) return;
  const primed = state.polls > 0;
  state.polls += 1;
  const last = state.last;
  if (!primed || (observation.kind === last.kind && observation.reset === last.reset && sameIds(observation.left, last.left) && sameIds(observation.right, last.right))) return;
  state.last = observation;
  emit("spotter-overlap", { kind: observation.kind, left: observation.left, right: observation.right, reset: observation.reset }, []);
}

const spotterPosition = defineHandler({
  event: "proximity-spotter", method: "native left/right reading changes",
  requires: ["identity.car-left-right"], readiness: [], optional: [],
  emits: ["spotter-position"],
  createState: () => ({ armed: false, previous: undefined as unknown, overlap: createOverlapState() }),
  run({ frame, context }, state, emit) {
    stepOverlap(context.spotter, state.overlap, emit);
    if (frame.resolved("identity.car-left-right")?.state !== "ok") return;
    const current = frame.ok("identity.car-left-right");
    if (current === undefined) return;
    if (!state.armed) {
      state.armed = true;
      state.previous = current;
      return;
    }
    const previous = state.previous;
    state.previous = current;
    if (equal(current, previous)) return;
    emit("spotter-position", { previous: previous as SpotterScalar, current: current as SpotterScalar }, ["identity.car-left-right"]);
  },
});

const spotterPositionFromRadar = defineHandler({
  event: "proximity-spotter", method: "radar left/right alongside counts change", source: "radar",
  requires: [], readiness: [], optional: [],
  emits: ["spotter-position"],
  createState: () => ({ armed: false, left: 0, right: 0, overlap: createOverlapState() }),
  run({ context }, state, emit) {
    stepOverlap(context.spotter, state.overlap, emit);
    const radar = context.radar;
    if (radar?.source !== "positions" || radar.state !== "live") {
      state.armed = false;
      return;
    }
    const { left, right } = radar;
    if (!state.armed) {
      state.armed = true;
      state.left = left;
      state.right = right;
      return;
    }
    if (left === state.left && right === state.right) return;
    const previous = [state.left, state.right];
    state.left = left;
    state.right = right;
    emit("spotter-position", { previous, current: [left, right] }, []);
  },
});

export const proximityPositions = radarEvent({ event: "proximity-spotter", mode: "positions", emits: ["spotter-overlap"], frame: spotterPositionFromRadar });
export const proximityNativeSide = radarEvent({ event: "proximity-spotter", mode: "native-side", emits: ["spotter-overlap"], frame: spotterPosition });

interface GateIds<Req extends TelemetryVariableId, Ready extends TelemetryVariableId> {
  readonly requires: readonly Req[];
  readonly readiness: readonly Ready[];
}

interface TimingGate<Req extends TelemetryVariableId> {
  readonly evidence: readonly TelemetryVariableId[];
  readonly open: (frame: OkFrame<Req>, context: GateContext) => boolean;
}

type TrafficGate<Req extends TelemetryVariableId> = (frame: OkFrame<Req>, context: GateContext) => boolean;

const LAP_PACE_MIN_DELTA_S = 0.05;

/** Long enough for the closest car behind to finish its lap too. */
const LAP_PACE_CALL_WINDOW_MS = 8_000;

interface LapPaceNeighbourState {
  observedAt: number;
  playerLastLapS: number | null;
  crossedAt: number;
  due: Record<GapSide, boolean>;
  behindBeforeLine: { carId: string | null; lastLapS: number | null } | null;
}
const createLapPaceNeighbourState = (): LapPaceNeighbourState => ({
  observedAt: Number.NEGATIVE_INFINITY, playerLastLapS: null, crossedAt: Number.NEGATIVE_INFINITY, due: { ahead: false, behind: false }, behindBeforeLine: null,
});
type LapPaceNeighbourEmit = Emit<"lap-pace-neighbour", "lap-pace-neighbour">;

function resetLapPaceNeighbour(state: LapPaceNeighbourState): void {
  state.playerLastLapS = null;
  state.crossedAt = Number.NEGATIVE_INFINITY;
  state.due = { ahead: false, behind: false };
  state.behindBeforeLine = null;
}

/** The car behind crosses the line after the player, so until then its last lap is an older one. */
function finishedSameLap(state: LapPaceNeighbourState, side: GapSide, carId: string | null, lastLapS: number | null): boolean {
  if (side === "ahead") return true;
  const before = state.behindBeforeLine;
  return before === null || (before.carId === carId && before.lastLapS !== lastLapS);
}

function emitLapPaceSide(
  state: LapPaceNeighbourState,
  side: GapSide,
  gapTrend: NonNullable<HandlerContext<"lap-pace-neighbour">["gapTrend"]>,
  evidence: readonly TelemetryVariableId[],
  emit: LapPaceNeighbourEmit,
): void {
  const neighbour = gapTrend[side];
  const pace = neighbour?.pace;
  const deltaS = pace?.lastLapDeltaS;
  if (!neighbour || !pace || !finite(deltaS) || !finishedSameLap(state, side, neighbour.carId, pace.lastLapS)) return;
  state.due[side] = false;
  if (Math.abs(deltaS) < LAP_PACE_MIN_DELTA_S) return;
  if (side === "behind" && neighbour.gapS > MAX_ANNOUNCED_GAP_BEHIND_S) return;
  emit("lap-pace-neighbour", { side, deltaS, source: pace.source }, evidence, side);
}

/** Returns whether the player finished a lap just now, so pace calls fit the moment. */
function followFinishLine(state: LapPaceNeighbourState, behind: LiveGapTrendData["behind"], lastLapS: number, now: number): boolean {
  if (lastLapS !== state.playerLastLapS) {
    const crossed = state.playerLastLapS !== null;
    state.playerLastLapS = lastLapS;
    state.crossedAt = crossed ? now : Number.NEGATIVE_INFINITY;
    state.due = { ahead: crossed, behind: crossed };
  }
  const calling = now - state.crossedAt <= LAP_PACE_CALL_WINDOW_MS;
  if (!calling || !state.due.behind) state.behindBeforeLine = behind?.pace ? { carId: behind.carId, lastLapS: behind.pace.lastLapS } : null;
  return calling;
}

function runLapPaceNeighbour(
  open: boolean,
  now: number,
  context: HandlerContext<"lap-pace-neighbour">,
  evidence: readonly TelemetryVariableId[],
  state: LapPaceNeighbourState,
  emit: LapPaceNeighbourEmit,
): void {
  if (!finite(now)) return;
  if (now < state.observedAt) resetLapPaceNeighbour(state);
  state.observedAt = now;
  const gapTrend = context.gapTrend;
  const lastLapS = gapTrend?.playerPace?.lastLapS ?? null;
  if (!gapTrend || lastLapS === null) return;
  if (!followFinishLine(state, gapTrend.behind, lastLapS, now) || !open) return;
  for (const side of GAP_SIDES) if (state.due[side]) emitLapPaceSide(state, side, gapTrend, evidence, emit);
}

export const lapPaceNeighbourHandler = <const Req extends TelemetryVariableId, const Ready extends TelemetryVariableId>(
  ids: GateIds<Req, Ready>,
  timing: TimingGate<Req>,
) => defineHandler({
  event: "lap-pace-neighbour", method: "lap time of the car ahead or behind against your last lap",
  requires: ids.requires, readiness: ids.readiness, optional: [],
  emits: ["lap-pace-neighbour"],
  createState: createLapPaceNeighbourState,
  run({ frame, context, sessionTimeMs }, state, emit) {
    runLapPaceNeighbour(timing.open(frame, context), sessionTimeMs, context, timing.evidence, state, emit);
  },
});

const QUALIFYING_SESSION = /qualif|superpole|shootout/i;

/** Lap times decide the order there, so reaching a car means nothing. */
const isQualifying = (type: unknown): boolean => typeof type === "string" && QUALIFYING_SESSION.test(type);

export const gapTrendHandler = <const Req extends TelemetryVariableId, const Ready extends TelemetryVariableId>(
  ids: GateIds<Req, Ready>,
  timing: TimingGate<Req>,
) => defineHandler({
  event: "gap-trend", method: "gap trend of the cars directly ahead and behind",
  requires: ids.requires, readiness: ids.readiness, optional: ["session.session-type"],
  emits: GAP_TREND_VARIANTS,
  createState: createGapTrendState,
  run({ frame, context, sessionTimeMs }, state, emit) {
    const sessionType = (frame as { ok(id: "session.session-type"): unknown }).ok("session.session-type");
    runGapTrend(!isQualifying(sessionType) && timing.open(frame, context), sessionTimeMs, context, timing.evidence, state, emit);
  },
});

export const battleAheadHandler = <const Req extends TelemetryVariableId, const Ready extends TelemetryVariableId>(
  ids: GateIds<Req, Ready>,
  timing: TimingGate<Req>,
) => defineHandler<"battle-ahead", Req | "motion.speed", Exclude<Ready, "motion.speed">, never, "battle-ahead", BattleAheadState>({
  event: "battle-ahead", method: "sustained close group of cars ahead while moving",
  requires: [...ids.requires, "motion.speed"],
  readiness: ids.readiness.filter((id): id is Exclude<Ready, "motion.speed"> => id !== "motion.speed"),
  optional: [],
  emits: ["battle-ahead"],
  createState: createBattleAheadState,
  run({ frame, context, sessionTimeMs }, state, emit) {
    const speed = frame.ok("motion.speed");
    const moving = finite(speed) && speed >= HAZARD_MIN_PLAYER_SPEED_MPS;
    runBattleAhead(moving && timing.open(frame, context), sessionTimeMs, context, timing.evidence, state, emit);
  },
});

export const incidentHandler = <
  const Req extends TelemetryVariableId,
  const Ready extends TelemetryVariableId,
  const V extends Variant<"incident">,
>(
  ids: GateIds<Req, Ready>,
  traffic: TrafficGate<Req>,
  emits: readonly V[],
) => defineHandler({
  event: "incident", method: "stopped car or group on track ahead",
  requires: ids.requires, readiness: ids.readiness.filter((id): id is Exclude<Ready, "motion.speed"> => id !== "motion.speed"), optional: ["motion.speed"],
  emits,
  createState: createIncidentState,
  run({ frame, context, sessionTimeMs }, state, emit) {
    const speed = (frame as { ok(id: "motion.speed"): unknown }).ok("motion.speed");
    const parked = finite(speed) && speed < INCIDENT_MIN_PLAYER_SPEED_MPS;
    runIncidents(!parked && traffic(frame, context), sessionTimeMs, context, state, emit, emits.some(variant => variant === "incident-pileup"));
  },
});

export const hazardHandler = <const Req extends TelemetryVariableId, const Ready extends TelemetryVariableId>(
  ids: GateIds<Req, Ready>,
  traffic: TrafficGate<Req>,
) => defineHandler<"hazard", Req | "motion.speed", Ready, never, Variant<"hazard">, HazardState>({
  event: "hazard", method: "stopped or slow car within eight seconds ahead",
  requires: ids.requires, readiness: ids.readiness, optional: [],
  emits: ["hazard-stopped-ahead", "hazard-slow-ahead"],
  createState: createHazardState,
  run({ frame, context, sessionTimeMs }, state, emit) {
    runHazards(frame.ok("motion.speed"), traffic(frame, context), sessionTimeMs, context, state, emit);
  },
});

const HEAVY_TRAFFIC_TRIGGER_COUNT = 3;
const HEAVY_TRAFFIC_REARM_COUNT = 2;

interface HeavyTrafficState { armed: boolean }

export const heavyTrafficHandler = <const Req extends TelemetryVariableId, const Ready extends TelemetryVariableId>(
  ids: GateIds<Req, Ready>,
  traffic: TrafficGate<Req>,
) => defineHandler<"heavy-traffic-ahead", Req | "motion.speed", Ready, never, Variant<"heavy-traffic-ahead">, HeavyTrafficState>({
  event: "heavy-traffic-ahead", method: "three or more cars close ahead on track",
  requires: ids.requires, readiness: ids.readiness, optional: [],
  emits: ["heavy-traffic-ahead"],
  createState: (): HeavyTrafficState => ({ armed: true }),
  run({ frame, context, sessionTimeMs }, state, emit) {
    const count = hazardGapTrend(frame.ok("motion.speed"), traffic(frame, context), sessionTimeMs, context)?.carsCloseAhead;
    if (!finite(count)) return;
    if (count < HEAVY_TRAFFIC_REARM_COUNT) state.armed = true;
    else if (state.armed && count >= HEAVY_TRAFFIC_TRIGGER_COUNT) {
      state.armed = false;
      emit("heavy-traffic-ahead", {}, ["motion.speed"]);
    }
  },
});

const RISKY_DRIVER_GAP_S = 3;
const RISKY_DRIVER_REPEAT_MS = 120_000;

interface RiskyCarState { inside: boolean; lastAt: number }
interface RiskyDriverState { cars: Map<string, RiskyCarState>; observedAt: number }

export const riskyDriverHandler = <const Req extends TelemetryVariableId, const Ready extends TelemetryVariableId>(
  ids: GateIds<Req, Ready>,
  traffic: TrafficGate<Req>,
) => defineHandler<"risky-driver-near", Req | "motion.speed", Ready, never, Variant<"risky-driver-near">, RiskyDriverState>({
  event: "risky-driver-near", method: "car graded medium or high risk (score of three or more) within three seconds ahead or behind",
  requires: ids.requires, readiness: ids.readiness, optional: [],
  emits: ["risky-driver-ahead", "risky-driver-behind"],
  createState: (): RiskyDriverState => ({ cars: new Map(), observedAt: Number.NEGATIVE_INFINITY }),
  run({ frame, context, sessionTimeMs }, state, emit) {
    const gapTrend = hazardGapTrend(frame.ok("motion.speed"), traffic(frame, context), sessionTimeMs, context);
    if (!gapTrend) return;
    if (sessionTimeMs < state.observedAt) state.cars.clear();
    state.observedAt = sessionTimeMs;
    const near = new Set<string>();
    for (const side of GAP_SIDES) {
      const neighbour = gapTrend[side];
      if (!neighbour || neighbour.carId === null || neighbour.gapS > RISKY_DRIVER_GAP_S) continue;
      const risky = gapTrend.riskyCars.find((car) => car.carId === neighbour.carId);
      if (!risky || !isCalloutRiskLevel(risky.level) || (side === "ahead" && trendFromRates(neighbour.closingSPerS, neighbour.closingSPerLap) === "growing")) continue;
      near.add(risky.carId);
      const car = state.cars.get(risky.carId) ?? { inside: false, lastAt: Number.NEGATIVE_INFINITY };
      state.cars.set(risky.carId, car);
      if (car.inside) continue;
      car.inside = true;
      if (sessionTimeMs - car.lastAt < RISKY_DRIVER_REPEAT_MS) continue;
      car.lastAt = sessionTimeMs;
      emit(`risky-driver-${side}`, { carId: risky.carId, driverName: risky.driverName, carNumber: risky.carNumber, reason: riskyDriverReason(risky), level: risky.level, ...boardDriverOf(gapTrend.boardDrivers, side) }, ["motion.speed"]);
    }
    for (const [carId, car] of state.cars) if (!near.has(carId)) car.inside = false;
  },
});
