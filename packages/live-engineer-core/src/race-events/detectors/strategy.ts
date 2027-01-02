import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { defineHandler, type Emit, type HandlerContext } from "../types";
import { createTimedRaceClock, lapLimit, limitedSessionSeconds, runsToTime, stepTimedRaceClock, type TimedRaceClock } from "./timed-race-clock";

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

const tankLapsFromCapacity = (frame: OkFrame<"fuel.fuel-capacity" | "fuel.fuel-per-lap">): number | undefined => {
  const laps = fuelLapsFromVolume(frame.ok("fuel.fuel-capacity"), frame.ok("fuel.fuel-per-lap"));
  return laps > 0 ? laps : undefined;
};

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
  // Arm from fuel volume alone so a late per-lap estimate is evaluated rather than becoming the startup baseline.
  // Startup and reconnect suppression still applies when both values are available on the first active frame.
  // Known limitation: a reconnect whose per-lap estimate arrives later is indistinguishable from a late estimate
  // and may warn once that estimate is available.
  requires: ["fuel.remaining-volume"], readiness: [], optional: ["fuel.fuel-per-lap"],
  emits: ["fuel-low", "fuel-critical"],
  createState: createFuelState,
  run({ frame, sessionTimeMs }, state, emit) {
    const volume = frame.ok<number>("fuel.remaining-volume");
    if (!finite(volume) || volume <= 0) {
      state.armed = false;
      state.lowSinceMs = undefined;
      clearLatches(state);
      return;
    }
    const perLap = frame.ok<number>("fuel.fuel-per-lap");
    const laps = fuelLapsFromVolume(volume, perLap);
    if (!state.armed) {
      state.armed = true;
      if (finite(laps)) {
        state.lowLatched = laps < 2;
        state.criticalLatched = laps < 1;
      }
      return;
    }
    if (!finite(laps)) {
      state.lowSinceMs = undefined;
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
    if (call) emit(call, { remainingLaps: laps, remainingVolume: volume, fuelPerLap: perLap as number }, volumeEvidence);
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
  /** How far the race laps can be too high, so that a stop is called only for a certain shortage. */
  possibleExcessLaps?: number;
  evidence: readonly TelemetryVariableId[];
}

const volumeTimedEvidence = ["timing.session-time-remain", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap"] as const;
const lapsTimedEvidence = ["race.is-timed-race", "timing.session-time-left-ms", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap"] as const;
const lapsTimedFinishEvidence = [...lapsTimedEvidence, "timing.lap-number", "timing.lap-fraction"] as const;
const lapsRaceEvidence = ["race.is-timed-race", "timing.total-laps", "timing.lap-number", "fuel.remaining-volume", "fuel.fuel-per-lap"] as const;
const lapsRaceFinishEvidence = [...lapsRaceEvidence, "timing.lap-fraction"] as const;

const raceRunning = (
  frame: OkFrame<"session.session-type" | "race.is-race-on">,
  context: FinishContext,
  phaseLive: () => boolean,
): boolean => {
  if (frame.ok("session.session-type") !== "race" || context.pit || context.spectating || context.formation || context.caution) return false;
  return frame.ok("race.is-race-on") === true && phaseLive();
};

const FINAL_PUSH_LAPS = 2;

const timedProjection = (fuelLaps: number, seconds: unknown, lastLap: unknown, evidence: readonly TelemetryVariableId[]): Projection | null => {
  if (!finite(seconds) || seconds <= 0 || !finite(lastLap) || lastLap <= 0) return null;
  const remaining = seconds / lastLap + 1;
  if (!finite(remaining)) return null;
  return { basis: "timed", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: fuelLaps, finalPushWindow: seconds <= FINAL_PUSH_LAPS * lastLap, possibleExcessLaps: 1, evidence };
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
  return { basis: "laps", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: fuelLaps, finalPushWindow: remaining <= FINAL_PUSH_LAPS, evidence: lapsRaceEvidence };
};

interface ClockedFlagState extends FlagState { clock: TimedRaceClock }
const createClockedFlagState = (): ClockedFlagState => ({ ...createFlagState(), clock: createTimedRaceClock() });

const projectOnRaceClock = (
  frame: OkFrame<"fuel.remaining-volume" | "fuel.fuel-per-lap" | "race.is-timed-race" | "timing.lap-number" | "timing.total-laps" | "timing.last-lap">,
  timeLeftMs: number | undefined,
): Projection | null => {
  const fuelLaps = fuelLapsFromVolume(frame.ok("fuel.remaining-volume"), frame.ok("fuel.fuel-per-lap"));
  if (!finite(fuelLaps) || fuelLaps < 0) return null;
  if (runsToTime(frame as OkFrame<TelemetryVariableId>)) {
    return timedProjection(fuelLaps, timeLeftMs === undefined ? undefined : timeLeftMs / 1000, frame.ok("timing.last-lap"), lapsTimedEvidence);
  }
  if (frame.ok("race.is-timed-race") !== false) return null;
  return lapRaceProjection(fuelLaps, frame.ok("timing.lap-number"), frame.ok("timing.total-laps"));
};

interface RecentPace { laps: number[]; typical?: number }
interface OwnFinishState extends FuelFinishState {
  clock: TimedRaceClock;
  pace: RecentPace;
  finish: { lap: number; lapsFromStart: number; possibleExcessLaps: number } | null;
}
const createOwnFinishState = (): OwnFinishState => ({ ...createFuelFinishState(), clock: createTimedRaceClock(), pace: { laps: [] }, finish: null });

/** The lap number and lap fraction can roll over on different frames, which would read as a whole lap too many or too few. */
const atLapLine = (fraction: number, margin: number): boolean => fraction < margin || fraction > 1 - margin;

const RACE_CLOCK_LINE_MARGIN = 0.02;

/** A slightly slower pace can end the race a lap earlier. */
const SLOWER_PACE = 1.02;

/** A timed race ends with the lap running when the clock does, so the laps left are whole laps less the part already driven. */
const projectTimedFinish = (
  projection: Projection, timeLeftMs: number | undefined, lap: unknown, fraction: unknown, state: OwnFinishState,
): Projection | null | undefined => {
  if (!finite(fraction) || !wholeNumber(lap) || timeLeftMs === undefined || !state.pace.typical) return projection;
  if (atLapLine(fraction, RACE_CLOCK_LINE_MARGIN)) return undefined;
  if (state.finish?.lap !== lap) {
    const lapsAt = (lapTime: number) => ownLapsUntil(timeLeftMs / 1000, fraction, lapTime, 0);
    const lapsFromStart = lapsAt(state.pace.typical);
    state.finish = { lap, lapsFromStart, possibleExcessLaps: lapsFromStart - lapsAt(state.pace.typical * SLOWER_PACE) };
  }
  return { ...projection, estimatedRaceLapsRemaining: state.finish.lapsFromStart - fraction, possibleExcessLaps: state.finish.possibleExcessLaps, evidence: lapsTimedFinishEvidence };
};

/** Whole laps left would make the fuel look up to a lap shorter towards the end of a lap. */
const projectLapRaceFinish = (projection: Projection, fraction: unknown): Projection | undefined => {
  if (!finite(fraction)) return projection;
  if (atLapLine(fraction, RACE_CLOCK_LINE_MARGIN)) return undefined;
  return {
    ...projection,
    estimatedRaceLapsRemaining: projection.estimatedRaceLapsRemaining - fraction,
    evidence: lapsRaceFinishEvidence,
  };
};

type ShortfallVariant = "fuel-save-required" | "fuel-box-required";
type FuelToFinishEmit = Emit<"fuel-to-finish", ShortfallVariant | "fuel-to-finish">;
type PushNowEmit = Emit<"push-now", "push-now">;

interface FuelFinishState { shortfall?: ShortfallVariant; said: Set<ShortfallVariant>; saidLastCall: Set<ShortfallVariant>; lowestFuelLaps: number }
const createFuelFinishState = (): FuelFinishState => ({ said: new Set(), saidLastCall: new Set(), lowestFuelLaps: Infinity });
const forgetShortfallCalls = (state: FuelFinishState): void => {
  state.said.clear();
  state.saidLastCall.clear();
};

const SAVEABLE_LAPS = 1;
const SHORTFALL_HYSTERESIS_LAPS = 0.5;

/** Repeat the warning while the driver can still act on it. */
const LAST_CALL_FUEL_LAPS = 3;

const shouldSayShort = ({ said, saidLastCall }: FuelFinishState, variant: ShortfallVariant, { fuelLapsRemaining }: Projection): boolean => {
  const lastCall = fuelLapsRemaining < LAST_CALL_FUEL_LAPS;
  const say = !said.has(variant) || (lastCall && !saidLastCall.has(variant));
  said.add(variant);
  if (lastCall) saidLastCall.add(variant);
  return say;
};

const shortfallVariant = (previous: ShortfallVariant | undefined, reserveLaps: number, { possibleExcessLaps = 0 }: Projection): ShortfallVariant | undefined => {
  if (reserveLaps >= (previous ? SHORTFALL_HYSTERESIS_LAPS : 0)) return undefined;
  const boxBelow = previous === "fuel-box-required" ? SHORTFALL_HYSTERESIS_LAPS - SAVEABLE_LAPS : -SAVEABLE_LAPS;
  return reserveLaps + possibleExcessLaps < boxBelow ? "fuel-box-required" : "fuel-save-required";
};

/** Less is only a changed fuel use. */
const REFUELLED_LAPS = 2;

/** A stop before one full tank reaches the finish only adds another stop, so it waits while the fuel lasts for one more lap after this one. */
const canStopLater = ({ fuelLapsRemaining, estimatedRaceLapsRemaining }: Projection, tankLaps: number | undefined): boolean => {
  const lapsAfterThisOne = Math.ceil(estimatedRaceLapsRemaining) - 1;
  const fuelAtNextLine = fuelLapsRemaining - (estimatedRaceLapsRemaining - lapsAfterThisOne);
  return tankLaps !== undefined && tankLaps < lapsAfterThisOne && fuelAtNextLine >= 1;
};

const followRefuelling = (state: FuelFinishState, fuelLaps: number): void => {
  const refuelled = fuelLaps > state.lowestFuelLaps + REFUELLED_LAPS;
  if (refuelled) state.saidLastCall.clear();
  state.lowestFuelLaps = refuelled ? fuelLaps : Math.min(state.lowestFuelLaps, fuelLaps);
};

const stepFuelToFinish = (state: FuelFinishState, projection: Projection | null, tankLaps: number | undefined, emit: FuelToFinishEmit): void => {
  if (!projection) {
    state.shortfall = undefined;
    return;
  }
  followRefuelling(state, projection.fuelLapsRemaining);
  const reserveLaps = projection.fuelLapsRemaining - projection.estimatedRaceLapsRemaining;
  const previous = state.shortfall;
  const variant = shortfallVariant(previous, reserveLaps, projection);
  state.shortfall = variant;
  if (!variant) forgetShortfallCalls(state);
  if (variant === "fuel-box-required" && canStopLater(projection, tankLaps)) return;
  if (variant ? !shouldSayShort(state, variant, projection) : !previous) return;
  const payload = {
    basis: projection.basis,
    estimatedRaceLapsRemaining: projection.estimatedRaceLapsRemaining,
    fuelLapsRemaining: projection.fuelLapsRemaining,
    reserveLaps,
  };
  emit(variant ?? "fuel-to-finish", payload, projection.evidence);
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
  readiness: ["race.pit-status", "race.flag-status"], optional: ["session.session-state", "fuel.fuel-capacity"],
  emits: ["fuel-save-required", "fuel-box-required", "fuel-to-finish"],
  createState: createFuelFinishState,
  run({ frame, context }, state, emit) {
    const live = () => {
      const phase = frame.ok("session.session-state");
      return phase === undefined || phase === livePhase;
    };
    stepFuelToFinish(state, raceRunning(frame, context, live) ? projectFromVolume(frame) : null, tankLapsFromCapacity(frame), emit);
  },
});

export const fuelToFinishOnRaceClock = defineHandler({
  event: "fuel-to-finish", method: "fuel volume ÷ fuel per lap against timed or lap race finish",
  requires: [
    "session.session-type", "race.is-race-on", "race.is-timed-race", "timing.session-time-left-ms", "timing.last-lap",
    "timing.total-laps", "timing.lap-number", "fuel.remaining-volume", "fuel.fuel-per-lap",
  ],
  readiness: ["race.pit-status", "race.flag-status"], optional: ["timing.lap-fraction", "fuel.fuel-capacity"],
  emits: ["fuel-save-required", "fuel-box-required", "fuel-to-finish"],
  createState: createOwnFinishState,
  run({ frame, context }, state, emit) {
    const timeLeftMs = stepTimedRaceClock(state.clock, frame);
    updatePace(state.pace, frame.ok("timing.last-lap"));
    const projection = raceRunning(frame, context, () => true) ? projectOnRaceClock(frame, timeLeftMs) : null;
    const fraction = frame.ok("timing.lap-fraction");
    const finish = projection?.basis === "timed"
      ? projectTimedFinish(projection, timeLeftMs, frame.ok("timing.lap-number"), fraction, state)
      : projection && projectLapRaceFinish(projection, fraction);
    if (finish !== undefined) stepFuelToFinish(state, finish, tankLapsFromCapacity(frame), emit);
  },
});

interface LineFuelState extends FuelFinishState { lap?: number; fuelLapsAtLine?: number; tankLapsAtLine?: number }
const createLineFuelState = (): LineFuelState => createFuelFinishState();

const followFuelAtLine = (state: LineFuelState, lap: number, fuelLaps: unknown, percent: unknown, firstLap: number): void => {
  if (lap === state.lap) return;
  const crossedLine = state.lap !== undefined && lap === state.lap + 1;
  if (lap === firstLap) {
    state.shortfall = undefined;
    forgetShortfallCalls(state);
  }
  state.lap = lap;
  state.fuelLapsAtLine = crossedLine && finite(fuelLaps) ? fuelLaps : undefined;
  state.tankLapsAtLine = finite(fuelLaps) && finite(percent) && percent > 0 ? fuelLaps * 100 / percent : undefined;
};

/** Compares fuel and laps left at the line, because without a lap fraction they only agree there. */
export const fuelToFinishFromScreenRaceLength = ({ firstLap }: { firstLap: 0 | 1 }) => defineHandler({
  event: "fuel-to-finish", method: "fuel laps remaining at the line against the race length read from the game screen",
  requires: ["timing.lap-number"], readiness: [], optional: ["fuel.laps-remaining", "fuel.fuel-percent", "race.is-race-on"],
  emits: ["fuel-save-required", "fuel-box-required", "fuel-to-finish"],
  createState: createLineFuelState,
  run({ frame, context }, state, emit) {
    const lap = frame.ok("timing.lap-number");
    const fuelLaps = frame.hasFresh("fuel.laps-remaining") ? frame.ok("fuel.laps-remaining") : undefined;
    if (frame.ok("race.is-race-on") === false || !wholeNumber(lap)) return;
    followFuelAtLine(state, lap, fuelLaps, frame.ok("fuel.fuel-percent"), firstLap);
    if (context.pitLane === "near") state.fuelLapsAtLine = undefined;
    const total = context.screenTotalLaps;
    if (state.fuelLapsAtLine === undefined || !total) return;
    const remaining = total - lap + firstLap;
    if (remaining < 1) return;
    stepFuelToFinish(state, {
      basis: "laps", estimatedRaceLapsRemaining: remaining, fuelLapsRemaining: state.fuelLapsAtLine, finalPushWindow: remaining <= FINAL_PUSH_LAPS,
      evidence: ["timing.lap-number", "fuel.laps-remaining"],
    }, state.tankLapsAtLine, emit);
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

export const pushNowOnRaceClock = defineHandler({
  event: "push-now", method: "fuel volume ÷ fuel per lap final push window",
  requires: [
    "session.session-type", "race.is-race-on", "race.is-timed-race", "timing.session-time-left-ms", "timing.last-lap",
    "timing.total-laps", "timing.lap-number", "fuel.remaining-volume", "fuel.fuel-per-lap",
  ],
  readiness: ["race.pit-status", "race.flag-status"], optional: [],
  emits: ["push-now"],
  createState: createClockedFlagState,
  run({ frame, context }, state, emit) {
    const timeLeftMs = stepTimedRaceClock(state.clock, frame);
    stepPushNow(state, raceRunning(frame, context, () => true) ? projectOnRaceClock(frame, timeLeftMs) : null, emit);
  },
});

const RECENT_LAPS = 3;

/** Typical recent lap time: one pit or incident lap must not swing the estimate. */
const updatePace = (pace: RecentPace, lapTime: unknown): void => {
  const { laps } = pace;
  if (!finite(lapTime) || lapTime <= 0 || lapTime === laps[laps.length - 1]) return;
  laps.push(lapTime);
  if (laps.length > RECENT_LAPS) laps.shift();
  const sorted = [...laps].sort((a, b) => a - b);
  pace.typical = sorted[laps.length === RECENT_LAPS ? 1 : 0];
};

interface FinishEstimate {
  basis: "timed" | "laps";
  /** Laps left counting the current one as whole. */
  laps: number;
  lap: number;
  white: boolean;
  evidence: readonly TelemetryVariableId[];
}

interface WhiteFlagFinishState {
  estimate: FinishEstimate | null;
  ownPace: RecentPace;
  leaderPace: RecentPace;
  leaderCar?: number;
}
const createWhiteFlagFinishState = (): WhiteFlagFinishState => ({ estimate: null, ownPace: { laps: [] }, leaderPace: { laps: [] } });

const whiteFlagFinishRequires = [
  "session.session-type", "race.is-race-on", "session.session-state", "session.session-flags", "timing.session-time-remain",
  "timing.lap-number", "timing.lap-fraction", "fuel.remaining-volume", "fuel.fuel-per-lap",
] as const;
const whiteFlagFinishOptional = [
  "timing.last-lap", "timing.total-laps", "race.race-position", "identity.player-car-index", "race.competitor.position",
  "race.competitor.car-index", "timing.competitor.lap-fraction", "timing.competitor.last-lap-time",
] as const;
type WhiteFlagFinishFrame = OkFrame<(typeof whiteFlagFinishRequires)[number] | (typeof whiteFlagFinishOptional)[number]>;

const lapFraction = (value: unknown): value is number => finite(value) && value >= 0 && value <= 1;

interface RaceLeader { self: boolean; fraction: number; lapTime?: unknown; car?: number }

const raceLeader = (frame: WhiteFlagFinishFrame, ownFraction: number): RaceLeader | undefined => {
  if (frame.ok("race.race-position") === 1) return { self: true, fraction: ownFraction };
  const car = frame.ok<readonly unknown[]>("race.competitor.position")?.indexOf(1) ?? -1;
  if (car < 0) return undefined;
  if (car === frame.ok("identity.player-car-index")) return { self: true, fraction: ownFraction };
  const fraction = frame.ok<readonly unknown[]>("timing.competitor.lap-fraction")?.[car];
  if (!lapFraction(fraction)) return undefined;
  // Positions and lap fractions are indexed by car; lap times follow the competitor roster.
  const row = frame.ok<readonly unknown[]>("race.competitor.car-index")?.indexOf(car) ?? -1;
  return { self: false, fraction, car, lapTime: frame.ok<readonly unknown[]>("timing.competitor.last-lap-time")?.[row] };
};

/** iRacing shows the white flag when the leader would not finish another lap in time, sometimes one lap late when that is close. */
const WHITE_FLAG_MARGIN_S = 10;

const LAP_ROUNDING = 1e-6;

const ownLapsUntil = (seconds: number, ownFraction: number, ownLapTime: number, leaderLapTime: number): number =>
  Math.max(1, Math.ceil(ownFraction + seconds / Math.max(ownLapTime, leaderLapTime) - LAP_ROUNDING));

const lapsOnceLeaderOnLastLap = (ownFraction: number, ownLapTime: number, leader: RaceLeader, leaderLapTime: number): number =>
  leader.self ? 1 : ownLapsUntil(leaderLapTime * (1 - leader.fraction), ownFraction, ownLapTime, leaderLapTime);

const lapsToTimedFinish = (seconds: number, ownFraction: number, ownLapTime: number, leader: RaceLeader, leaderLapTime: number): number => {
  const leaderLapLeft = leaderLapTime * (1 - leader.fraction);
  const leaderFullLaps = Math.floor((seconds + WHITE_FLAG_MARGIN_S - leaderLapLeft) / leaderLapTime);
  if (leaderFullLaps < 0) return lapsOnceLeaderOnLastLap(ownFraction, ownLapTime, leader, leaderLapTime);
  if (leader.self) return leaderFullLaps + 2;
  return ownLapsUntil(leaderLapLeft + (leaderFullLaps + 1) * leaderLapTime, ownFraction, ownLapTime, leaderLapTime);
};

const lapLimitedEvidence = ["timing.total-laps", "timing.lap-number", "timing.lap-fraction", ...volumeEvidence] as const;
const timeLimitedEvidence = [...volumeTimedEvidence, "timing.lap-fraction"] as const;
const whiteFlagEvidence = ["session.session-flags", "timing.lap-fraction", ...volumeEvidence] as const;

const trackPaces = (frame: WhiteFlagFinishFrame, state: WhiteFlagFinishState, leader: RaceLeader | undefined): void => {
  if (leader?.car !== state.leaderCar) {
    state.leaderCar = leader?.car;
    state.leaderPace = { laps: [] };
  }
  updatePace(state.ownPace, frame.ok("timing.last-lap"));
  updatePace(state.leaderPace, leader?.lapTime);
};

const estimateWhiteFlagFinish = (
  state: WhiteFlagFinishState, leader: RaceLeader | undefined, basis: FinishEstimate["basis"], lap: number, ownFraction: number,
): FinishEstimate | null => {
  if (!leader) return null;
  const ownPace = state.ownPace.typical ?? 1;
  const laps = lapsOnceLeaderOnLastLap(ownFraction, ownPace, leader, state.leaderPace.typical ?? ownPace);
  return { basis, lap, white: true, laps, evidence: whiteFlagEvidence };
};

const estimateTimedFinish = (
  frame: WhiteFlagFinishFrame, state: WhiteFlagFinishState, leader: RaceLeader | undefined, lap: number, ownFraction: number,
): FinishEstimate | null => {
  const ownPace = state.ownPace.typical;
  const leaderPace = state.leaderPace.typical ?? ownPace;
  const seconds = limitedSessionSeconds(frame);
  if (!seconds || ownPace === undefined || leaderPace === undefined) return null;
  const laps = lapsToTimedFinish(seconds, ownFraction, ownPace, leader ?? { self: true, fraction: ownFraction }, leaderPace);
  return { basis: "timed", lap, white: false, laps, evidence: timeLimitedEvidence };
};

const estimateFinish = (
  frame: WhiteFlagFinishFrame, state: WhiteFlagFinishState, leader: RaceLeader | undefined, lap: number, ownFraction: number, white: boolean,
): FinishEstimate | null => {
  const total = lapLimit(frame);
  if (white) return estimateWhiteFlagFinish(state, leader, total === undefined ? "timed" : "laps", lap, ownFraction);
  if (total === undefined) return estimateTimedFinish(frame, state, leader, lap, ownFraction);
  return lap >= 1 && lap <= total ? { basis: "laps", lap, white, laps: total - lap + 1, evidence: lapLimitedEvidence } : null;
};

/** Estimated once per lap and flag: lap fraction is distance, not time, so a live estimate would wobble by a lap around each lap. */
const currentEstimate = (frame: WhiteFlagFinishFrame, state: WhiteFlagFinishState, ownFraction: number, whiteBit: number): FinishEstimate | null => {
  const lap = frame.ok("timing.lap-number");
  const flags = frame.ok("session.session-flags");
  if (!wholeNumber(lap) || !finite(flags)) return null;
  const white = (flags & whiteBit) !== 0;
  const leader = raceLeader(frame, ownFraction);
  trackPaces(frame, state, leader);
  const known = state.estimate;
  return known?.lap === lap && known.white === white ? known : estimateFinish(frame, state, leader, lap, ownFraction, white);
};

const WHITE_FLAG_LINE_MARGIN = 0.01;

/** Null when nothing can be projected, undefined to keep the last answer while the car is at the line. */
const projectWhiteFlagFinish = (
  frame: WhiteFlagFinishFrame, context: FinishContext, state: WhiteFlagFinishState, race: { racingState: number; whiteBit: number },
): Projection | null | undefined => {
  const fraction = frame.ok("timing.lap-fraction");
  const fuelLaps = fuelLapsFromVolume(frame.ok("fuel.remaining-volume"), frame.ok("fuel.fuel-per-lap"));
  const running = raceRunning(frame, context, () => frame.ok("session.session-state") === race.racingState);
  if (!running || !lapFraction(fraction) || !finite(fuelLaps)) {
    state.estimate = null;
    return null;
  }
  if (atLapLine(fraction, WHITE_FLAG_LINE_MARGIN)) return undefined;
  const estimate = currentEstimate(frame, state, fraction, race.whiteBit);
  state.estimate = estimate;
  return estimate && {
    basis: estimate.basis,
    estimatedRaceLapsRemaining: estimate.laps - fraction,
    fuelLapsRemaining: fuelLaps,
    finalPushWindow: estimate.laps <= FINAL_PUSH_LAPS,
    possibleExcessLaps: estimate.basis === "timed" && !estimate.white ? 1 : 0,
    evidence: estimate.evidence,
  };
};

export const fuelToFinishWithWhiteFlagLap = (race: { racingState: number; whiteBit: number }) => defineHandler({
  event: "fuel-to-finish", method: "fuel volume ÷ fuel per lap against the lap limit, or the timed finish including the white-flag lap",
  requires: whiteFlagFinishRequires, readiness: [], optional: [...whiteFlagFinishOptional, "fuel.fuel-capacity"],
  emits: ["fuel-save-required", "fuel-box-required", "fuel-to-finish"],
  createState: (): WhiteFlagFinishState & FuelFinishState => ({ ...createWhiteFlagFinishState(), ...createFuelFinishState() }),
  run({ frame, context }, state, emit) {
    const projection = projectWhiteFlagFinish(frame, context, state, race);
    if (projection !== undefined) stepFuelToFinish(state, projection, tankLapsFromCapacity(frame), emit);
  },
});

export const pushNowWithWhiteFlagLap = (race: { racingState: number; whiteBit: number }) => defineHandler({
  event: "push-now", method: "fuel volume ÷ fuel per lap final push window, including the white-flag lap",
  requires: whiteFlagFinishRequires, readiness: [], optional: whiteFlagFinishOptional,
  emits: ["push-now"],
  createState: (): WhiteFlagFinishState & FlagState => ({ ...createWhiteFlagFinishState(), ...createFlagState() }),
  run({ frame, context }, state, emit) {
    const projection = projectWhiteFlagFinish(frame, context, state, race);
    if (projection !== undefined) stepPushNow(state, projection, emit);
  },
});

const isPit = (value: unknown): boolean =>
  value === true || value === 1 || value === "pit" || value === "in-pit" || value === "pit_lane" || value === "in_pit" || value === "pit-stall";

type PitLaneEmit = Emit<"pit-lane", "pit-entry" | "pit-exit">;
interface PitLaneState { armed: boolean; previous: unknown }
const createPitLaneState = (): PitLaneState => ({ armed: false, previous: undefined });

const stepPitLane = (state: PitLaneState, current: unknown, evidence: TelemetryVariableId, emit: PitLaneEmit): void => {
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
  if (nowPit) emit("pit-entry", { status: "in-pit" }, [evidence]);
  else emit("pit-exit", { status: "out-of-pit" }, [evidence]);
};

export const pitLaneFromStatus = defineHandler({
  event: "pit-lane", method: "pit status transitions",
  requires: ["race.pit-status"], readiness: [], optional: [],
  emits: ["pit-entry", "pit-exit"],
  createState: createPitLaneState,
  run({ frame }, state, emit) { stepPitLane(state, frame.ok("race.pit-status"), "race.pit-status", emit); },
});

export const pitLaneFromPitRoad = defineHandler({
  event: "pit-lane", method: "pit road transitions",
  requires: ["race.on-pit-road"], readiness: [], optional: ["race.is-race-on"],
  emits: ["pit-entry", "pit-exit"],
  createState: createPitLaneState,
  run({ frame }, state, emit) {
    if (frame.ok("race.is-race-on") === false) {
      state.armed = false;
      return;
    }
    stepPitLane(state, frame.ok("race.on-pit-road"), "race.on-pit-road", emit);
  },
});
