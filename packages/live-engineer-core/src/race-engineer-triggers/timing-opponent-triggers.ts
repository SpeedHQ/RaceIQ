import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { RaceEngineerTriggerFunction, RaceEngineerTriggerDraftV1, RaceEngineerTriggerInputV1 } from "./contracts";
import type { PreviousValueState } from "./common";
import { isPitStatus } from "./status";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const arr = (v: unknown): readonly unknown[] | undefined => Array.isArray(v) ? v : undefined;
const draft = (eventKey: string, payload: Record<string, RaceEngineerTriggerDraftV1["payload"][string]>, evidenceSemanticIds: TelemetryVariableId[]): RaceEngineerTriggerDraftV1 => ({ eventKey, severity: "info", payload, evidenceSemanticIds });

const index = (value: unknown): value is number => finite(value) && Number.isInteger(value) && value >= 0;
const outOfPits = (value: unknown): boolean => value === false || value === "out";
const disarm = (state: PreviousValueState): null => { state.armed = false; state.previous = undefined; return null; };
const roster = (
  input: RaceEngineerTriggerInputV1,
  columns: readonly (readonly unknown[] | undefined)[],
): { cars: readonly number[]; drivers: readonly string[] } | null => {
  const cars = arr(input.frame.ok("race.competitor.car-index"));
  const drivers = arr(input.frame.ok("race.competitor.driver-id"));
  if (!cars || !drivers || !cars.length || cars.length > 64 || drivers.length !== cars.length ||
      !columns.every(column => column?.length === cars.length)) return null;
  const seen = new Set<number>();
  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    const driver = drivers[i];
    if (!index(car) || seen.has(car) || typeof driver !== "string" || !driver.trim()) return null;
    seen.add(car);
  }
  return { cars: cars as readonly number[], drivers: drivers as readonly string[] };
};

type GapTrend = "closing" | "growing";
type GapSample = {
  car: number; driver: string; gap: number; sampledAt: number;
  announcedTrend: GapTrend | null; announcedAt: number;
};
type TimingState = {
  player: number; driver: string; position: number; observedAt: number;
  ahead?: GapSample; behind?: GapSample;
};
const timingEvidence = [
  "session.session-type", "session.session-state", "identity.player-car-index", "race.pit-status",
  "race.competitor.car-index", "race.competitor.driver-id", "race.competitor.position", "race.competitor.pit-status",
] satisfies TelemetryVariableId[];

export const triggerTimings: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  if (input.context.simulator !== "acc") return disarm(state);
  const phase = input.frame.ok("session.session-state");
  if (input.frame.ok("session.session-type") !== "race" || phase !== 5 ||
      !outOfPits(input.frame.ok("race.pit-status")) || input.context.caution || input.context.spectating) return disarm(state);
  const positions = arr(input.frame.ok("race.competitor.position"));
  const pits = arr(input.frame.ok("race.competitor.pit-status"));
  const connected = arr(input.frame.ok("race.competitor.connected"));
  const identity = roster(input, [positions, pits, connected]);
  const player = input.frame.ok("identity.player-car-index");
  const now = input.sessionTimeMs;
  if (!identity || !positions || !pits || !index(player) || !finite(now)) return disarm(state);
  const playerRow = identity.cars.indexOf(player);
  const position = positions[playerRow];
  if (playerRow < 0 || !index(position) || position < 1 || !outOfPits(pits[playerRow]) ||
      connected?.[playerRow] !== true) return disarm(state);
  const positivePositions = positions.filter((value) => index(value) && value > 0);
  if (new Set(positivePositions).size !== positivePositions.length) return disarm(state);
  const driver = identity.drivers[playerRow]!;
  let previous = state.armed ? state.previous as TimingState : undefined;
  if (!previous || now < previous.observedAt || previous.player !== player ||
      previous.driver !== driver || previous.position !== position) {
    previous = { player, driver, position, observedAt: now };
  }
  previous.observedAt = now;
  state.armed = true;
  state.previous = previous;
  const events: RaceEngineerTriggerDraftV1[] = [];
  for (const side of ["ahead", "behind"] as const) {
    const row = positions.indexOf(position + (side === "ahead" ? -1 : 1));
    const rawGap = input.frame.ok(side === "ahead" ? "timing.gap-ahead-ms" : "timing.gap-behind-ms");
    const gap = finite(rawGap) ? rawGap / 1000 : undefined;
    if (row < 0 || !outOfPits(pits[row]) || connected?.[row] !== true ||
        !finite(gap) || gap < 0 || gap > 120) {
      delete previous[side];
      continue;
    }
    const car = identity.cars[row]!;
    const competitorDriver = identity.drivers[row]!;
    const sample = previous[side];
    if (!sample || sample.car !== car || sample.driver !== competitorDriver) {
      previous[side] = { car, driver: competitorDriver, gap, sampledAt: now, announcedTrend: null, announcedAt: now - 30_000 };
      continue;
    }
    if (now - sample.sampledAt < 10_000) continue;
    const previousGapSeconds = sample.gap;
    const changeSeconds = gap - previousGapSeconds;
    sample.gap = gap;
    sample.sampledAt = now;
    const trend: GapTrend | null = changeSeconds <= -1 ? "closing" : changeSeconds >= 1 ? "growing" : null;
    if (!trend) { sample.announcedTrend = null; continue; }
    if (trend === sample.announcedTrend || now - sample.announcedAt < 30_000) continue;
    sample.announcedTrend = trend;
    sample.announcedAt = now;
    events.push({
      ...draft(`gap-${side}-${trend}`, { competitorIndex: car, gapSeconds: gap, previousGapSeconds, changeSeconds },
        [...timingEvidence, "race.competitor.connected", side === "ahead" ? "timing.gap-ahead-ms" : "timing.gap-behind-ms"]),
      subjectId: String(car),
    });
  }
  return events.length ? events : null;
};

// No watch selection exists in the engineer input/config; never invent watched cars.
export const triggerWatchedOpponents: RaceEngineerTriggerFunction<PreviousValueState> = () => null;

// ACC, AC Evo and Forza do not publish a source-backed skill rating.
export const triggerRatings: RaceEngineerTriggerFunction<PreviousValueState> = () => null;

type DriverState = { observedAt: number; drivers: Map<number, string> };
export const triggerDriverSwaps: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  if (input.context.simulator !== "acc") return disarm(state);
  const connected = arr(input.frame.ok("race.competitor.connected"));
  const identity = roster(input, [connected]);
  if (!identity || !finite(input.sessionTimeMs)) return disarm(state);
  const previous = state.armed ? state.previous as DriverState : undefined;
  const drivers = new Map<number, string>();
  const events: RaceEngineerTriggerDraftV1[] = [];
  for (let i = 0; i < identity.cars.length; i++) {
    if (connected?.[i] !== true) continue;
    const car = identity.cars[i]!;
    const driver = identity.drivers[i]!;
    const prior = previous && input.sessionTimeMs >= previous.observedAt ? previous.drivers.get(car) : undefined;
    drivers.set(car, driver);
    if (prior === undefined || prior === driver) continue;
    events.push({
      ...draft("driver-changed", { competitorIndex: car, previousDriverId: prior, driverId: driver },
        ["race.competitor.car-index", "race.competitor.driver-id", "race.competitor.connected"]),
      subjectId: String(car),
    });
  }
  state.armed = true;
  state.previous = { observedAt: input.sessionTimeMs, drivers } satisfies DriverState;
  return events.length ? events : null;
};

type LapTimesState = { lap: unknown; valid: unknown; bestTime?: number; lastTime?: number };

const lapCompleted = (state: PreviousValueState, previous: LapTimesState, lap: number, time: number, evidence: TelemetryVariableId[]): RaceEngineerTriggerDraftV1 => {
  const current = state.previous as LapTimesState;
  const valid = previous.valid !== false;
  const improvement = !valid ? undefined
    : previous.bestTime !== undefined && time < previous.bestTime ? "personal-best"
    : previous.lastTime !== undefined && time < previous.lastTime ? "faster"
    : undefined;
  current.lastTime = valid ? time : undefined;
  current.bestTime = valid && (previous.bestTime === undefined || time < previous.bestTime) ? time : previous.bestTime;
  return draft("lap-completed", improvement ? { lap, time, improvement } : { lap, time }, evidence);
};

export const triggerLapTimes: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const lap = input.frame.ok("timing.lap-number");
  const last = input.frame.ok("timing.last-lap");
  const previous = state.previous as LapTimesState | undefined;
  const current: LapTimesState = { lap, valid: input.frame.ok("timing.current-lap-valid"), bestTime: previous?.bestTime, lastTime: previous?.lastTime };
  if (!state.armed) { state.armed = true; state.previous = current; return null; }
  state.previous = current;
  if (!previous || !finite(lap) || !finite(previous.lap) || lap <= previous.lap || !finite(last) || last <= 0) return null;
  if (input.frame.simulator === "fm-2023") return lapCompleted(state, previous, previous.lap, last, ["timing.lap-number", "timing.last-lap"]);
  if (isPitStatus(input.frame.ok("race.pit-status"))) return null;
  return lapCompleted(state, previous, previous.lap, last, ["timing.lap-number", "timing.last-lap", "race.pit-status"]);
};

type OppState = { laps: Map<number, number> };
export const triggerOpponents: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const cars = arr(input.frame.ok("race.competitor.car-index"));
  const laps = arr(input.frame.ok("race.competitor.laps-complete"));
  if (!cars || !laps || cars.length !== laps.length || cars.length > 64) return null;
  const s = (state.previous && typeof state.previous === "object" && "laps" in state.previous ? state.previous : { laps: new Map<number, number>() }) as OppState;
  if (!state.armed) { state.armed = true; state.previous = s; }
  const events: RaceEngineerTriggerDraftV1[] = [];
  for (let i = 0; i < cars.length; i++) {
    const car = cars[i];
    const lap = laps[i];
    if (!finite(car) || !finite(lap)) continue;
    const prior = s.laps.get(car);
    if (prior !== undefined && lap > prior) {
      events.push(draft("opponent-lap-completed", { competitorIndex: car, lap }, ["race.competitor.car-index", "race.competitor.laps-complete"]));
    }
    s.laps.set(car, lap);
  }
  state.previous = s;
  return events.length ? events : null;
};

type MultiState = { latched: Set<number>; distances: Map<number, number> };
export const triggerMulticlassWarnings: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const cls = input.frame.ok("identity.player-car-class-id");
  const px = input.frame.ok("motion.position-x");
  const pz = input.frame.ok("motion.position-z");
  const classes = arr(input.frame.ok("race.competitor.car-class-id"));
  const cars = arr(input.frame.ok("race.competitor.car-index"));
  const connected = arr(input.frame.ok("race.competitor.connected"));
  const pits = arr(input.frame.ok("race.competitor.pit-status"));
  const xs = arr(input.frame.ok("motion.competitor.position-x"));
  const zs = arr(input.frame.ok("motion.competitor.position-z"));
  if (typeof cls !== "string" || !finite(px) || !finite(pz) || !classes || !cars || !connected || !pits || !xs || !zs || classes.length > 64 || ![cars, connected, pits, xs, zs].every(a => a.length === classes.length)) return null;
  const s = (state.previous && typeof state.previous === "object" && "distances" in state.previous ? state.previous : { latched: new Set<number>(), distances: new Map<number, number>() }) as MultiState;
  const latched = new Set<number>();
  const distances = new Map<number, number>();
  const events: RaceEngineerTriggerDraftV1[] = [];
  for (let i = 0; i < classes.length; i++) {
    const competitorClass = classes[i];
    const car = cars[i];
    const pit = pits[i];
    const x = xs[i];
    const z = zs[i];
    if (typeof competitorClass !== "string" || competitorClass === cls || !finite(car) || connected[i] !== true || !finite(x) || !finite(z) || isPitStatus(pit)) continue;
    const distance = Math.hypot(x - px, z - pz);
    const previousDistance = s.distances.get(car);
    distances.set(car, distance);
    if (distance > 25) continue;
    if (s.latched.has(car)) { latched.add(car); continue; }
    if (previousDistance === undefined || distance >= previousDistance) continue;
    latched.add(car);
    events.push({
      ...draft("multiclass-traffic", { competitorIndex: car }, ["identity.player-car-class-id", "motion.position-x", "motion.position-z", "race.competitor.car-index", "race.competitor.connected", "race.competitor.pit-status", "race.competitor.car-class-id", "motion.competitor.position-x", "motion.competitor.position-z"]),
      subjectId: String(car),
    });
  }
  s.latched = latched;
  s.distances = distances;
  state.previous = s;
  return events.length ? events : null;
};
