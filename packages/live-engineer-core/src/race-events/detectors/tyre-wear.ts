import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { WHEEL_POSITIONS, defineHandler, type Emit, type HandlerContext, type HandlerFrame } from "../types";
import { RACE_SESSION_TYPES, createEvoFinalLapState, lapStartedOnClock, type EvoFinalLapState } from "./session";

const HELD_MS = 3_000;
const NEW_TYRE_HEALTH_GAIN = 0.05;
const WORN = { cliff: 1, dead: 2 } as const;
const EVIDENCE: TelemetryVariableId[] = ["tires.tire-wear"];

type WearFrame = HandlerFrame<"tires.tire-wear" | "timing.lap-number", never>;
type CountedLapFrame = HandlerFrame<"timing.lap-number" | "timing.total-laps", never>;
type SessionTypeFrame = Pick<HandlerFrame<"session.session-type", never>, "ok">;
type RunningRaceFrame = Pick<HandlerFrame<"session.session-type" | "race.is-race-on", never>, "ok">;

interface TyreWornState {
  lowestHealth: (number | undefined)[];
  renewedSinceMs: (number | undefined)[];
  said: number[];
  due: number;
  dueSinceMs: number;
}
const createTyreWornState = (): TyreWornState => ({ lowestHealth: [], renewedSinceMs: [], said: [0, 0, 0, 0], due: 0, dueSinceMs: 0 });

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const wheelHealths = (frame: WearFrame): (number | undefined)[] => {
  const wear = frame.hasFresh("tires.tire-wear") ? frame.ok("tires.tire-wear") : undefined;
  return WHEEL_POSITIONS.map((_, wheel) => {
    const used: unknown = Array.isArray(wear) ? wear[wheel] : undefined;
    return finite(used) && used >= 0 && used <= 1 ? 1 - used : undefined;
  });
};

const wornLevel = (health: number | undefined, { cliffPct, deadPct }: TireThresholds): number => {
  if (health === undefined) return 0;
  const healthPct = health * 100;
  return healthPct <= deadPct ? WORN.dead : healthPct <= cliffPct ? WORN.cliff : 0;
};

const isRenewed = (state: TyreWornState, wheel: number, health: number | undefined, now: number): boolean => {
  const lowest = state.lowestHealth[wheel];
  if (health === undefined || lowest === undefined || health <= lowest + NEW_TYRE_HEALTH_GAIN) {
    state.renewedSinceMs[wheel] = undefined;
    if (health !== undefined && (lowest === undefined || health < lowest)) state.lowestHealth[wheel] = health;
    return false;
  }
  const since = state.renewedSinceMs[wheel] ??= now;
  if (now - since < HELD_MS) return false;
  state.renewedSinceMs[wheel] = undefined;
  state.lowestHealth[wheel] = health;
  return true;
};

/** Worn tires left on at a stop were the driver's choice, so only their next level is called. */
const noteRenewedTyres = (state: TyreWornState, healths: readonly (number | undefined)[], levels: readonly number[], now: number): void => {
  const renewed = healths.map((health, wheel) => isRenewed(state, wheel, health, now));
  if (renewed.includes(true)) state.said = levels.map((level, wheel) => (renewed[wheel] ? 0 : level));
};

/** The worst level to call, or 0 until it has lasted long enough. */
const heldDueLevel = (state: TyreWornState, levels: readonly number[], callable: boolean, now: number): number => {
  const due = callable ? Math.max(0, ...levels.filter((level, wheel) => level > state.said[wheel]!)) : 0;
  if (due !== state.due) {
    state.due = due;
    state.dueSinceMs = now;
  }
  return now - state.dueSinceMs < HELD_MS ? 0 : due;
};

const stepTyreWorn = (
  { frame, context, sessionTimeMs: now }: { frame: WearFrame; context: HandlerContext<"tyre-worn">; sessionTimeMs: number },
  state: TyreWornState,
  racing: boolean,
  emit: Emit<"tyre-worn", "tyres-cliff" | "tyres-dead">,
): void => {
  const thresholds = context.tireThresholds;
  if (!thresholds) return;
  const healths = wheelHealths(frame);
  const levels = healths.map((health, wheel) => wornLevel(health, thresholds[wheel]!));
  noteRenewedTyres(state, healths, levels, now);
  const callable = racing && !context.pit && !context.spectating && !context.formation;
  const due = heldDueLevel(state, levels, callable, now);
  const lap = frame.ok("timing.lap-number");
  if (due === 0 || !finite(lap)) return;
  state.said = state.said.map((said) => Math.max(said, due));
  emit(due === WORN.dead ? "tyres-dead" : "tyres-cliff", {
    wheels: WHEEL_POSITIONS.filter((_, wheel) => levels[wheel]! >= due),
    lowestHealth: Math.min(...healths.filter(finite)),
    lap,
  }, EVIDENCE);
};

const isRaceSession = (frame: SessionTypeFrame): boolean => RACE_SESSION_TYPES.has(frame.ok("session.session-type"));
const isRaceRunning = (frame: RunningRaceFrame): boolean => isRaceSession(frame) && frame.ok("race.is-race-on") !== false;
const onLastCountedLap = (frame: CountedLapFrame): boolean => {
  const lap = frame.ok("timing.lap-number");
  const total = frame.ok("timing.total-laps");
  return finite(lap) && finite(total) && total > 0 && lap >= total;
};

export const tyreWornUntilLastCountedLap = defineHandler({
  event: "tyre-worn", method: "measured wear per wheel until the last counted lap of a race",
  requires: ["timing.lap-number"], readiness: [],
  optional: ["tires.tire-wear", "session.session-type", "timing.total-laps"],
  emits: ["tyres-cliff", "tyres-dead"],
  createState: createTyreWornState,
  run: (input, state, emit) => stepTyreWorn(input, state, isRaceSession(input.frame) && !onLastCountedLap(input.frame), emit),
});

interface ClockedTyreWornState extends TyreWornState { race: EvoFinalLapState; finalLap?: number }

const onFinalEvoLap = (
  frame: HandlerFrame<"timing.lap-number" | "timing.total-laps" | "timing.is-last-lap" | "timing.session-time-left-ms" | "race.is-timed-race" | "timing.last-lap" | "race.race-position", never>,
  state: ClockedTyreWornState,
): boolean => {
  const lap = frame.ok<number>("timing.lap-number");
  if (lapStartedOnClock(frame, state.race, Number.isInteger(lap) ? lap : undefined)) state.finalLap = lap;
  if (frame.ok("timing.is-last-lap") === true || (lap !== undefined && lap === state.finalLap)) return true;
  return frame.ok("race.is-timed-race") === false && onLastCountedLap(frame);
};

export const tyreWornUntilRaceClockLap = defineHandler({
  event: "tyre-worn", method: "measured wear per wheel until the last lap by race clock, last-lap flag or lap count",
  requires: ["timing.lap-number"], readiness: [],
  optional: [
    "tires.tire-wear", "session.session-type", "race.is-race-on", "timing.total-laps", "timing.is-last-lap",
    "timing.session-time-left-ms", "race.is-timed-race", "timing.last-lap", "race.race-position",
  ],
  emits: ["tyres-cliff", "tyres-dead"],
  createState: (): ClockedTyreWornState => ({ ...createTyreWornState(), race: createEvoFinalLapState() }),
  run(input, state, emit) {
    const ending = onFinalEvoLap(input.frame, state);
    stepTyreWorn(input, state, isRaceRunning(input.frame) && !ending, emit);
  },
});

export const tyreWornUntilFinishStatus = (status: { finishedCode: number }) => defineHandler({
  event: "tyre-worn", method: "measured wear per wheel until the own finish status is finished",
  requires: ["timing.lap-number"], readiness: [],
  optional: ["tires.tire-wear", "session.session-type", "race.is-race-on", "race.finish-status"],
  emits: ["tyres-cliff", "tyres-dead"],
  createState: createTyreWornState,
  run: (input, state, emit) =>
    stepTyreWorn(input, state, isRaceRunning(input.frame) && input.frame.ok("race.finish-status") !== status.finishedCode, emit),
});

export const tyreWornUntilScreenRaceLength = ({ firstLap }: { firstLap: 0 | 1 }) => defineHandler({
  event: "tyre-worn", method: "measured wear per wheel while driving, until the last lap of the race length read from the game screen",
  requires: ["timing.lap-number"], readiness: [],
  optional: ["tires.tire-wear", "race.is-race-on"],
  emits: ["tyres-cliff", "tyres-dead"],
  createState: createTyreWornState,
  run(input, state, emit) {
    const { frame, context } = input;
    const lap = frame.ok("timing.lap-number");
    const ending = context.screenTotalLaps !== undefined && finite(lap) && lap - firstLap + 1 >= context.screenTotalLaps;
    const driving = frame.ok("race.is-race-on") !== false && context.pitLane !== "near";
    stepTyreWorn(input, state, driving && !ending, emit);
  },
});

export const tyreWornInRace = defineHandler({
  event: "tyre-worn", method: "measured wear per wheel while a race is running",
  requires: ["timing.lap-number"], readiness: [],
  optional: ["tires.tire-wear", "session.session-type", "race.is-race-on"],
  emits: ["tyres-cliff", "tyres-dead"],
  createState: createTyreWornState,
  run: (input, state, emit) => stepTyreWorn(input, state, isRaceRunning(input.frame), emit),
});
