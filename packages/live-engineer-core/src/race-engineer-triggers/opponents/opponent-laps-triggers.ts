import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { RaceEngineerTriggerFunction, RaceEngineerTriggerDraftV1, RaceEngineerTriggerInputV1 } from "../contracts";
import type { PreviousValueState } from "../common";
import { disarm } from "../common";
import { isPitStatus } from "../status";

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const arr = (v: unknown): readonly unknown[] | undefined => Array.isArray(v) ? v : undefined;
const draft = (eventKey: string, payload: Record<string, RaceEngineerTriggerDraftV1["payload"][string]>, evidenceSemanticIds: TelemetryVariableId[]): RaceEngineerTriggerDraftV1 => ({ eventKey, severity: "info", payload, evidenceSemanticIds });
const index = (value: unknown): value is number => finite(value) && Number.isInteger(value) && value >= 0;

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
