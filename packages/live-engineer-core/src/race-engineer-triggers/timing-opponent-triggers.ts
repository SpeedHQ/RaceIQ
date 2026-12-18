import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { RaceEngineerTriggerFunction, RaceEngineerTriggerDraftV1, RaceEngineerTriggerInputV1 } from "./contracts";
import type { PreviousValueState } from "./common";
import type { GameId } from "@raceiq/shared/games/ids";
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

type GapDirection = "closing" | "growing";
type SideState = { car: string | null; announced: GapDirection | null; announcedAt: number };
type TimingState = { observedAt: number; ahead?: SideState; behind?: SideState };

const MIN_CLOSING_S_PER_LAP = 0.3;
const MAX_ANNOUNCED_GAP_S = 5;
const SIDE_COOLDOWN_MS = 30_000;
const IRACING_RACING_STATE = 4;
const IRACING_FLAG_GREEN = 0x4;
const IRACING_FLAGS_NOT_GREEN = 0x8 | 0x10 | 0x100 | 0x200 | 0x4000 | 0x8000;
const GAP_EVIDENCE: Partial<Record<GameId, TelemetryVariableId[]>> = {
  acc: ["timing.gap-ahead-ms", "timing.gap-behind-ms"],
  "ac-evo": ["timing.gap-ahead-ms", "timing.gap-behind-ms"],
  iracing: ["timing.competitor.relative-gap"],
  "f1-2025": ["timing.competitor.gap-to-ahead"],
};

const timingGate = (input: RaceEngineerTriggerInputV1): boolean => {
  const { frame, context } = input;
  if (context.spectating || frame.ok("session.session-type") !== "race") return false;
  switch (context.simulator) {
    case "acc":
      return frame.ok("session.session-state") === 5 && outOfPits(frame.ok("race.pit-status")) && !context.caution;
    case "ac-evo":
      return frame.ok("race.flag-status") !== undefined && outOfPits(frame.ok("race.pit-status")) && !context.caution;
    case "f1-2025":
      return frame.ok("race.safety-car-status") === 0 && frame.ok("race.flag-status") !== undefined &&
        frame.ok("race.pit-status") !== undefined && !context.pit && !context.caution;
    case "iracing": {
      const flags = frame.ok("session.session-flags");
      return frame.ok("session.session-state") === IRACING_RACING_STATE && finite(flags) &&
        (flags & IRACING_FLAG_GREEN) !== 0 && (flags & IRACING_FLAGS_NOT_GREEN) === 0 && frame.ok("race.on-pit-road") === false;
    }
    default:
      return false;
  }
};

export const triggerTimings: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const gapTrend = input.context.gapTrend;
  const now = input.sessionTimeMs;
  if (!gapTrend || !finite(now) || !timingGate(input)) return disarm(state);
  let previous = state.armed ? state.previous as TimingState : undefined;
  if (!previous || now < previous.observedAt) previous = { observedAt: now };
  previous.observedAt = now;
  state.armed = true;
  state.previous = previous;
  const evidence = GAP_EVIDENCE[input.context.simulator] ?? [];
  const events: RaceEngineerTriggerDraftV1[] = [];
  for (const side of ["ahead", "behind"] as const) {
    const neighbour = gapTrend[side];
    if (!neighbour || neighbour.closingSPerLap === null || neighbour.gapS > MAX_ANNOUNCED_GAP_S) {
      delete previous[side];
      continue;
    }
    let sample = previous[side];
    if (!sample || sample.car !== neighbour.carId) {
      sample = { car: neighbour.carId, announced: null, announcedAt: Number.NEGATIVE_INFINITY };
      previous[side] = sample;
    }
    const closing = neighbour.closingSPerLap;
    const trend: GapDirection | null = closing >= MIN_CLOSING_S_PER_LAP ? "closing" : closing <= -MIN_CLOSING_S_PER_LAP ? "growing" : null;
    if (!trend) { sample.announced = null; continue; }
    if (trend === sample.announced || now - sample.announcedAt < SIDE_COOLDOWN_MS) continue;
    sample.announced = trend;
    sample.announcedAt = now;
    const car = neighbour.carId === null ? Number.NaN : Number(neighbour.carId);
    events.push({
      ...draft(`gap-${side}-${trend}`, { competitorIndex: Number.isFinite(car) ? car : null, gapSeconds: neighbour.gapS, closingSPerLap: closing }, evidence),
      subjectId: neighbour.carId ?? side,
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

type LapTimesState = {
  lap: unknown;
  valid: unknown;
  fraction?: number;
  bestTime?: number;
  lastTime?: number;
  midLapTime?: number;
  bestMidLapTime?: number;
  lapsSincePaceUpdate?: number;
};

const PACE_UPDATE_INTERVAL_LAPS = 3;
const GOOD_PACE_TOLERANCE = 1.01;
const MID_LAP_FRACTION = 0.5;

const lapCompleted = (state: PreviousValueState, previous: LapTimesState, lap: number, time: number, evidence: TelemetryVariableId[]): RaceEngineerTriggerDraftV1 => {
  const current = state.previous as LapTimesState;
  const valid = previous.valid !== false;
  const improvement = !valid ? undefined
    : previous.bestTime !== undefined && time < previous.bestTime ? "personal-best"
    : previous.lastTime !== undefined && time < previous.lastTime ? "faster"
    : undefined;
  const newBest = valid && (previous.bestTime === undefined || time < previous.bestTime);
  current.lastTime = valid ? time : undefined;
  current.bestTime = newBest ? time : previous.bestTime;
  current.bestMidLapTime = newBest ? previous.midLapTime : previous.bestMidLapTime;
  return draft("lap-completed", improvement ? { lap, time, improvement } : { lap, time }, evidence);
};

export const triggerLapTimes: RaceEngineerTriggerFunction<PreviousValueState> = (input, state) => {
  const lap = input.frame.ok("timing.lap-number");
  const last = input.frame.ok("timing.last-lap");
  const previous = state.previous as LapTimesState | undefined;
  const fraction = input.frame.ok("timing.lap-fraction");
  const newLap = finite(lap) && finite(previous?.lap) && lap > previous.lap;
  const current: LapTimesState = {
    lap,
    valid: input.frame.ok("timing.current-lap-valid"),
    fraction: finite(fraction) ? fraction : undefined,
    bestTime: previous?.bestTime,
    lastTime: previous?.lastTime,
    midLapTime: newLap ? undefined : previous?.midLapTime,
    bestMidLapTime: previous?.bestMidLapTime,
    lapsSincePaceUpdate: previous?.lapsSincePaceUpdate === undefined ? undefined : previous.lapsSincePaceUpdate + (newLap ? 1 : 0),
  };
  if (!state.armed) { state.armed = true; state.previous = current; return null; }
  state.previous = current;
  if (!newLap) return midLapPace(input, previous, current);
  if (!previous || !finite(lap) || !finite(previous.lap) || !finite(last) || last <= 0) return null;
  if (input.frame.simulator === "fm-2023") return lapCompleted(state, previous, previous.lap, last, ["timing.lap-number", "timing.last-lap"]);
  if (isPitStatus(input.frame.ok("race.pit-status"))) return null;
  return lapCompleted(state, previous, previous.lap, last, ["timing.lap-number", "timing.last-lap", "race.pit-status"]);
};

function midLapPace(input: RaceEngineerTriggerInputV1, previous: LapTimesState | undefined, current: LapTimesState): RaceEngineerTriggerDraftV1 | null {
  const elapsed = input.frame.ok("timing.current-lap");
  if (previous?.fraction === undefined || current.fraction === undefined || !finite(elapsed) || elapsed <= 0) return null;
  if (previous.fraction >= MID_LAP_FRACTION || current.fraction < MID_LAP_FRACTION) return null;
  if (current.valid === false || (input.frame.simulator !== "fm-2023" && isPitStatus(input.frame.ok("race.pit-status")))) return null;
  current.midLapTime = elapsed;
  const best = current.bestMidLapTime;
  if (best === undefined || elapsed > best * GOOD_PACE_TOLERANCE) return null;
  if (current.lapsSincePaceUpdate !== undefined && current.lapsSincePaceUpdate < PACE_UPDATE_INTERVAL_LAPS) return null;
  current.lapsSincePaceUpdate = 0;
  return draft("pace-update", { lap: finite(current.lap) ? current.lap : 0, deltaMs: Math.round((elapsed - best) * 1000) }, ["timing.lap-fraction", "timing.current-lap"]);
}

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
