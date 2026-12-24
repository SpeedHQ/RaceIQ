import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { defineHandler, type Emit, type HandlerContext } from "../types";
import { createTimedRaceClock, runsToTime, stepTimedRaceClock, type TimedRaceClock } from "./timed-race-clock";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

interface OkFrame<Id extends TelemetryVariableId> {
  ok<T = unknown>(id: Id): T | undefined;
}

interface FuelState {
  armed: boolean;
  lowLatched: boolean;
  criticalLatched: boolean;
  lowSinceMs?: number;
  pitAfterLap?: number;
  advisedLap?: number;
}

const createFuelState = (): FuelState => ({ armed: false, lowLatched: false, criticalLatched: false });

type FuelContext = HandlerContext<"fuel-warning">;
type FuelWarningEmit = Emit<"fuel-warning", "fuel-low" | "fuel-critical">;
type PitWindowEmit = Emit<"fuel-warning", "pit-this-lap" | "pit-pit-pit">;

const volumeEvidence = ["fuel.remaining-volume", "fuel.fuel-per-lap"] as const;
const lapsEvidence = ["fuel.laps-remaining"] as const;

const clearLatches = (state: FuelState): void => {
  state.lowLatched = false;
  state.criticalLatched = false;
};

const fuelLapsFromVolume = (volume: unknown, perLap: unknown): number =>
  finite(volume) && volume >= 0 && finite(perLap) && perLap > 0 ? volume / perLap : NaN;

const nextVolumeCall = (state: FuelState, laps: number): "fuel-critical" | "fuel-low" | undefined => {
  if (laps < 1 && !state.criticalLatched) {
    state.criticalLatched = true;
    state.lowLatched = true;
    return "fuel-critical";
  }
  if (state.lowLatched) return undefined;
  state.lowLatched = true;
  return "fuel-low";
};

const fuelVolumeHandler = (method: string, settleMs: number) => defineHandler({
  event: "fuel-warning", method,
  requires: ["fuel.remaining-volume", "fuel.fuel-per-lap"], readiness: [], optional: [],
  emits: ["fuel-low", "fuel-critical"],
  createState: createFuelState,
  run({ frame, sessionTimeMs }, state, emit) {
    const volume = frame.ok<number>("fuel.remaining-volume");
    const perLap = frame.ok<number>("fuel.fuel-per-lap");
    const laps = fuelLapsFromVolume(volume, perLap);
    if (!finite(laps) || (volume as number) <= 0) {
      state.armed = false;
      state.lowSinceMs = undefined;
      clearLatches(state);
      return;
    }
    if (!state.armed) {
      state.armed = true;
      state.lowLatched = laps < 2;
      state.criticalLatched = laps < 1;
      return;
    }
    if (laps >= 2) {
      state.lowSinceMs = undefined;
      clearLatches(state);
      return;
    }
    state.lowSinceMs ??= sessionTimeMs;
    if (sessionTimeMs - state.lowSinceMs < settleMs) return;
    const call = nextVolumeCall(state, laps);
    if (call) emit(call, { remainingLaps: laps, remainingVolume: volume as number, fuelPerLap: perLap as number }, volumeEvidence);
  },
});

export const fuelFromVolume = fuelVolumeHandler("fuel volume ÷ fuel per lap", 0);

// AC Evo drains and refills the tank to the race setup on the grid within two seconds.
export const fuelFromSteadyVolume = fuelVolumeHandler("fuel volume ÷ fuel per lap, once low for three seconds", 3_000);

const expirePitAfter = (state: FuelState, laps: number, lap: unknown, context: FuelContext): void => {
  if (state.pitAfterLap !== undefined && (laps >= 1 || context.pit || !finite(lap) || lap < state.pitAfterLap)) state.pitAfterLap = undefined;
};

const expireAdvised = (state: FuelState, laps: number, lap: unknown, context: FuelContext): void => {
  if (state.advisedLap !== undefined && (context.pit || lap !== state.advisedLap || laps >= 1)) state.advisedLap = undefined;
};

const raiseCritical = (
  state: FuelState,
  laps: number,
  lap: unknown,
  context: FuelContext,
  emit: FuelWarningEmit,
  pitWindow: PitWindowEmit | null,
): boolean => {
  if (laps >= 1 || state.criticalLatched) return false;
  state.criticalLatched = true;
  state.lowLatched = true;
  if (pitWindow && !context.pit && finite(lap)) state.pitAfterLap = lap;
  emit("fuel-critical", { remainingLaps: laps }, lapsEvidence);
  return true;
};

const adviseThisLap = (state: FuelState, laps: number, lap: unknown, pitWindow: PitWindowEmit | null): boolean => {
  if (!pitWindow || !finite(lap) || state.pitAfterLap === undefined || lap <= state.pitAfterLap) return false;
  const crossedLine = lap === state.pitAfterLap + 1;
  state.pitAfterLap = undefined;
  if (!crossedLine) return false;
  state.advisedLap = lap;
  pitWindow("pit-this-lap", { lap, remainingLaps: laps }, [...lapsEvidence, "timing.lap-number"]);
  return true;
};

const adviseEntry = (state: FuelState, laps: number, context: FuelContext, pitWindow: PitWindowEmit | null): boolean => {
  const distance = context.distanceToPitEntryM;
  if (!pitWindow || state.advisedLap === undefined || !finite(distance) || distance > 200) return false;
  state.advisedLap = undefined;
  if (distance <= 0) return false;
  pitWindow("pit-pit-pit", { distanceToPitEntryM: distance, remainingLaps: laps }, [...lapsEvidence, "timing.distance-traveled"]);
  return true;
};

const stepLapsFuel = (
  state: FuelState,
  laps: unknown,
  lap: unknown,
  context: FuelContext,
  emit: FuelWarningEmit,
  pitWindow: PitWindowEmit | null,
): void => {
  if (!state.armed) {
    state.armed = true;
    return;
  }
  if (!finite(laps)) return;
  expirePitAfter(state, laps, lap, context);
  expireAdvised(state, laps, lap, context);
  if (laps >= 2) {
    clearLatches(state);
    return;
  }
  if (raiseCritical(state, laps, lap, context, emit, pitWindow) || adviseThisLap(state, laps, lap, pitWindow) || adviseEntry(state, laps, context, pitWindow)) return;
  if (!state.lowLatched) {
    state.lowLatched = true;
    emit("fuel-low", { remainingLaps: laps }, lapsEvidence);
  }
};

export const fuelFromLapsRemainingWithPitWindow = defineHandler({
  event: "fuel-warning", method: "native fuel laps remaining with pit window advice",
  requires: ["fuel.laps-remaining"], readiness: [], optional: ["timing.lap-number"],
  emits: ["fuel-low", "fuel-critical", "pit-this-lap", "pit-pit-pit"],
  createState: createFuelState,
  run({ frame, context }, state, emit) {
    const laps = frame.ok("fuel.laps-remaining");
    const lap = frame.hasFresh("timing.lap-number") ? frame.ok("timing.lap-number") : undefined;
    stepLapsFuel(state, laps, lap, context, emit, emit);
  },
});

interface FlagState { armed: boolean; previous: boolean | undefined }
const createFlagState = (): FlagState => ({ armed: false, previous: undefined });
const disarm = (state: FlagState): void => {
  state.armed = false;
  state.previous = undefined;
};

type FinishContext = HandlerContext<"fuel-to-finish">;
interface Projection {
  basis: "timed" | "laps";
  estimatedRaceLapsRemaining: number;
  fuelLapsRemaining: number;
  finalPushWindow: boolean;
  evidence: readonly TelemetryVariableId[];
}

const volumeTimedEvidence = ["timing.session-time-remain", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap"] as const;
const lapsTimedEvidence = ["race.is-timed-race", "timing.session-time-left-ms", "timing.last-lap", "fuel.laps-remaining"] as const;
const lapsRaceEvidence = ["race.is-timed-race", "timing.total-laps", "timing.lap-number", "fuel.laps-remaining"] as const;

const raceRunning = (
  frame: OkFrame<"session.session-type" | "race.is-race-on">,
  context: FinishContext,
  phaseLive: () => boolean,
): boolean => {
  if (frame.ok("session.session-type") !== "race" || context.pit || context.spectating || context.formation || context.caution) return false;
  return frame.ok("race.is-race-on") === true && phaseLive();
};

const timedProjection = (fuelLaps: number, seconds: unknown, lastLap: unknown, evidence: readonly TelemetryVariableId[]): Projection | null => {
  if (!finite(seconds) || seconds <= 0 || !finite(lastLap) || lastLap <= 0) return null;
  const remaining = seconds / lastLap + 1;
  if (!finite(remaining)) return null;
  return { basis: "timed", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: fuelLaps, finalPushWindow: seconds <= 2 * lastLap, evidence };
};

const projectFromVolume = (
  frame: OkFrame<"fuel.remaining-volume" | "fuel.fuel-per-lap" | "timing.session-time-remain" | "timing.last-lap">,
): Projection | null => {
  const volume = frame.ok<number>("fuel.remaining-volume");
  const perLap = frame.ok<number>("fuel.fuel-per-lap");
  const fuelLaps = fuelLapsFromVolume(volume, perLap);
  if (!finite(fuelLaps) || fuelLaps < 0) return null;
  return timedProjection(fuelLaps, frame.ok("timing.session-time-remain"), frame.ok("timing.last-lap"), volumeTimedEvidence);
};

const wholeNumber = (value: unknown): value is number => Number.isInteger(value);

const lapRaceProjection = (fuelLaps: number, lap: unknown, total: unknown): Projection | null => {
  if (!wholeNumber(lap) || !wholeNumber(total) || lap < 1 || total < lap) return null;
  const remaining = total - lap + 1;
  return { basis: "laps", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: fuelLaps, finalPushWindow: remaining <= 2, evidence: lapsRaceEvidence };
};

interface ClockedFlagState extends FlagState { clock: TimedRaceClock }
const createClockedFlagState = (): ClockedFlagState => ({ ...createFlagState(), clock: createTimedRaceClock() });

const projectFromLapsRemaining = (
  frame: OkFrame<"fuel.laps-remaining" | "race.is-timed-race" | "timing.lap-number" | "timing.total-laps" | "timing.last-lap">,
  timeLeftMs: number | undefined,
): Projection | null => {
  const fuelLaps = frame.ok("fuel.laps-remaining");
  if (!finite(fuelLaps) || fuelLaps < 0) return null;
  if (runsToTime(frame as OkFrame<TelemetryVariableId>)) {
    return timedProjection(fuelLaps, timeLeftMs === undefined ? undefined : timeLeftMs / 1000, frame.ok("timing.last-lap"), lapsTimedEvidence);
  }
  if (frame.ok("race.is-timed-race") !== false) return null;
  return lapRaceProjection(fuelLaps, frame.ok("timing.lap-number"), frame.ok("timing.total-laps"));
};

type FuelToFinishEmit = Emit<"fuel-to-finish", "fuel-save-required" | "fuel-to-finish">;
type PushNowEmit = Emit<"push-now", "push-now">;

const stepFuelToFinish = (state: FlagState, projection: Projection | null, emit: FuelToFinishEmit): void => {
  if (!projection) return disarm(state);
  const reserveLaps = projection.fuelLapsRemaining - projection.estimatedRaceLapsRemaining;
  const wasShort = state.previous === true;
  const short = wasShort ? reserveLaps < 0.5 : reserveLaps < 0;
  state.previous = short;
  if (!state.armed) {
    state.armed = true;
    return;
  }
  if (short === wasShort) return;
  const payload = {
    basis: projection.basis,
    estimatedRaceLapsRemaining: projection.estimatedRaceLapsRemaining,
    fuelLapsRemaining: projection.fuelLapsRemaining,
    reserveLaps,
  };
  if (short) emit("fuel-save-required", payload, projection.evidence);
  else emit("fuel-to-finish", payload, projection.evidence);
};

const stepPushNow = (state: FlagState, projection: Projection | null, emit: PushNowEmit): void => {
  if (!projection) return disarm(state);
  const reserveLaps = projection.fuelLapsRemaining - projection.estimatedRaceLapsRemaining;
  const push = projection.finalPushWindow && reserveLaps >= 0.5;
  const announced = state.previous === true;
  if (!state.armed) {
    state.armed = true;
    state.previous = push;
    return;
  }
  if (!projection.finalPushWindow) state.previous = false;
  if (!push || announced) return;
  state.previous = true;
  emit("push-now", {
    reason: "fuel-backed-finish",
    basis: projection.basis,
    estimatedRaceLapsRemaining: projection.estimatedRaceLapsRemaining,
    fuelLapsRemaining: projection.fuelLapsRemaining,
    reserveLaps,
  }, projection.evidence);
};

export const fuelToFinishFromVolume = (livePhase: number) => defineHandler({
  event: "fuel-to-finish", method: "fuel volume ÷ fuel per lap against timed race finish",
  requires: [
    "session.session-type", "race.is-race-on", "timing.session-time-remain", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap",
  ],
  readiness: ["race.pit-status", "race.flag-status"], optional: ["session.session-state"],
  emits: ["fuel-save-required", "fuel-to-finish"],
  createState: createFlagState,
  run({ frame, context }, state, emit) {
    const live = () => {
      const phase = frame.ok("session.session-state");
      return phase === undefined || phase === livePhase;
    };
    stepFuelToFinish(state, raceRunning(frame, context, live) ? projectFromVolume(frame) : null, emit);
  },
});

export const fuelToFinishFromLapsRemaining = defineHandler({
  event: "fuel-to-finish", method: "native fuel laps remaining against timed or lap race finish",
  requires: [
    "session.session-type", "race.is-race-on", "race.is-timed-race", "timing.session-time-left-ms", "timing.last-lap",
    "timing.total-laps", "timing.lap-number", "fuel.laps-remaining",
  ],
  readiness: ["race.pit-status", "race.flag-status"], optional: [],
  emits: ["fuel-save-required", "fuel-to-finish"],
  createState: createClockedFlagState,
  run({ frame, context }, state, emit) {
    const timeLeftMs = stepTimedRaceClock(state.clock, frame);
    stepFuelToFinish(state, raceRunning(frame, context, () => true) ? projectFromLapsRemaining(frame, timeLeftMs) : null, emit);
  },
});

export const pushNowFromVolume = (livePhase: number) => defineHandler({
  event: "push-now", method: "fuel volume ÷ fuel per lap final push window",
  requires: [
    "session.session-type", "race.is-race-on", "timing.session-time-remain", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap",
  ],
  readiness: ["race.pit-status", "race.flag-status"], optional: ["session.session-state"],
  emits: ["push-now"],
  createState: createFlagState,
  run({ frame, context }, state, emit) {
    const live = () => {
      const phase = frame.ok("session.session-state");
      return phase === undefined || phase === livePhase;
    };
    stepPushNow(state, raceRunning(frame, context, live) ? projectFromVolume(frame) : null, emit);
  },
});

export const pushNowFromLapsRemaining = defineHandler({
  event: "push-now", method: "native fuel laps remaining final push window",
  requires: [
    "session.session-type", "race.is-race-on", "race.is-timed-race", "timing.session-time-left-ms", "timing.last-lap",
    "timing.total-laps", "timing.lap-number", "fuel.laps-remaining",
  ],
  readiness: ["race.pit-status", "race.flag-status"], optional: [],
  emits: ["push-now"],
  createState: createClockedFlagState,
  run({ frame, context }, state, emit) {
    const timeLeftMs = stepTimedRaceClock(state.clock, frame);
    stepPushNow(state, raceRunning(frame, context, () => true) ? projectFromLapsRemaining(frame, timeLeftMs) : null, emit);
  },
});

const isPit = (value: unknown): boolean =>
  value === true || value === 1 || value === "pit" || value === "in-pit" || value === "pit_lane" || value === "in_pit" || value === "pit-stall";

export const pitLaneFromStatus = defineHandler({
  event: "pit-lane", method: "pit status transitions",
  requires: ["race.pit-status"], readiness: [], optional: [],
  emits: ["pit-entry", "pit-exit"],
  createState: () => ({ armed: false, previous: undefined as unknown }),
  run({ frame }, state, emit) {
    const current = frame.ok("race.pit-status");
    if (!state.armed) {
      state.armed = true;
      state.previous = current;
      return;
    }
    const previous = state.previous;
    state.previous = current;
    if (current === undefined || previous === undefined || Object.is(current, previous)) return;
    const wasPit = isPit(previous);
    const nowPit = isPit(current);
    if (wasPit === nowPit) return;
    if (nowPit) emit("pit-entry", { status: "in-pit" }, ["race.pit-status"]);
    else emit("pit-exit", { status: "out-of-pit" }, ["race.pit-status"]);
  },
});
