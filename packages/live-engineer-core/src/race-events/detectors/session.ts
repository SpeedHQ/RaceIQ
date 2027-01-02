import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { enumCode } from "../common";
import { isPitStatus } from "../status";
import { defineHandler, type Emit } from "../types";
import { createTimedRaceClock, lapLimit, limitedSessionSeconds, stepTimedRaceClock, type TimedRaceClock } from "./timed-race-clock";

interface Reader {
  hasFresh(id: string): boolean;
  ok<T = unknown>(id: string): T | undefined;
}

interface EdgeState<T> {
  armed: boolean;
  previous: T;
}

const edgeState = <T>(): EdgeState<T | undefined> => ({ armed: false, previous: undefined });

const freshValue = <T>(frame: Reader, id: string): T | undefined => (frame.hasFresh(id) ? frame.ok<T>(id) : undefined);
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isRace = (frame: Reader): boolean => frame.ok("session.session-type") === "race";
const validPosition = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1;

const MOVING_MPS = 3;
/** Sitting in the pits or parked, places change because others leave, not because anyone passed. */
const parked = (frame: Reader, context: { pit: boolean }): boolean => {
  const speed = freshValue<number>(frame, "motion.speed");
  return context.pit || (finite(speed) && speed < MOVING_MPS);
};

interface PositionStep {
  position: number;
  previous: unknown;
}

type PositionId = "race.race-position" | "race.player-class-position";

const positionStep = (frame: Reader, context: { pit: boolean }, state: EdgeState<unknown>, id: PositionId = "race.race-position"): PositionStep | null => {
  const current = freshValue<number>(frame, id);
  if (!state.armed) {
    state.armed = true;
    state.previous = current;
    return null;
  }
  const previous = state.previous;
  state.previous = current;
  if (current === undefined || !Number.isInteger(current) || current < 1 || Object.is(current, previous) || parked(frame, context)) return null;
  return { position: current, previous };
};

const positionPayload = (step: PositionStep) =>
  validPosition(step.previous) ? { position: step.position, previous: step.previous } : { position: step.position };

export const positionOverall = defineHandler({
  event: "position-changed", method: "overall position change with a known previous position",
  requires: ["race.race-position"], readiness: [], optional: ["motion.speed"],
  emits: ["position-changed"],
  createState: () => edgeState<unknown>(),
  run({ frame, context }, state, emit) {
    const step = positionStep(frame, context, state);
    if (step === null || !validPosition(step.previous)) return;
    emit("position-changed", { position: step.position, previous: step.previous, scope: "overall" }, ["race.race-position"]);
  },
});

export const positionInClass = defineHandler({
  event: "position-changed", method: "class position change with a known previous position",
  requires: ["race.player-class-position"], readiness: [], optional: ["motion.speed"],
  emits: ["position-changed"],
  createState: () => edgeState<unknown>(),
  run({ frame, context }, state, emit) {
    const step = positionStep(frame, context, state, "race.player-class-position");
    if (step === null || !validPosition(step.previous)) return;
    emit("position-changed", { position: step.position, previous: step.previous, scope: "class" }, ["race.player-class-position"]);
  },
});

const positionOnAgreement = <const Req extends TelemetryVariableId>(
  method: string,
  requires: readonly Req[],
  agrees: (frame: Reader) => boolean,
) => defineHandler({
  event: "position-changed", method,
  requires, readiness: [], optional: ["motion.speed"],
  emits: ["position-changed"],
  createState: () => edgeState<unknown>(),
  run({ frame, context }, state, emit) {
    const step = positionStep(frame, context, state);
    if (step === null || !agrees(frame)) return;
    emit("position-changed", positionPayload(step), requires);
  },
});

const classListsAgree = (frame: Reader): boolean => {
  const overall = freshValue<unknown[]>(frame, "race.competitor.position");
  const inClass = freshValue<unknown[]>(frame, "race.competitor.class-position");
  return Array.isArray(overall) && Array.isArray(inClass) && overall.length > 0 && overall.length === inClass.length && overall.every((value, index) => Object.is(value, inClass[index]));
};

const everyCompetitorInPlayerClass = (frame: Reader): boolean => {
  const playerClass = freshValue<unknown>(frame, "identity.player-car-class-id");
  const competitorClasses = freshValue<unknown[]>(frame, "race.competitor.car-class-id");
  return playerClass !== undefined && Array.isArray(competitorClasses) && competitorClasses.length > 0 && competitorClasses.every((value) => Object.is(value, playerClass));
};

export const positionAgreeingClassLists = positionOnAgreement(
  "position change when overall and class position lists agree",
  ["race.race-position", "race.competitor.position", "race.competitor.class-position"],
  classListsAgree,
);

export const positionSingleClassField = positionOnAgreement(
  "position change when every competitor shares the player's class",
  ["race.race-position", "identity.player-car-class-id", "race.competitor.car-class-id"],
  everyCompetitorInPlayerClass,
);

/** A timer that drops back further into the lap is a rewind, not a restart. */
const LAP_RESTART_MAX_ELAPSED_S = 5;
const timerRestarted = (previous: number, elapsed: number): boolean => elapsed < previous && elapsed < LAP_RESTART_MAX_ELAPSED_S;

const PLAUSIBLE_PLACES = 3;
const DISTANT_POSITION_HOLD_MS = 10_000;

interface RacePositionState {
  clock: TimedRaceClock;
  accepted?: number;
  distantSinceMs?: number;
  elapsed?: number;
  /** Online races start inside lap one, shown only by the lap timer restarting. */
  started: boolean;
  ranked?: number;
}

const RANKED_SESSIONS = new Set<unknown>(["practice", "qualifying"]);
const RANKING_AFTER_LAP_S = 10;

/** Outside races the position ranks best laps, so it only says something about the driver right after their own lap. */
const rankingChange = (state: RacePositionState, position: number, sinceLapS: unknown): number | undefined => {
  const previous = state.ranked;
  state.ranked = position;
  const afterOwnLap = finite(sinceLapS) && sinceLapS >= 0 && sinceLapS < RANKING_AFTER_LAP_S;
  return afterOwnLap && previous !== position ? previous : undefined;
};

/** Previous position when this one is a believable change. AC Evo flashes P1 mid-race, so a jump of many places only resyncs once it lasts. */
const believableChange = (state: RacePositionState, position: number, sessionTimeMs: number): number | undefined => {
  const previous = state.accepted;
  const distant = previous !== undefined && Math.abs(position - previous) > PLAUSIBLE_PLACES;
  if (distant) {
    state.distantSinceMs ??= sessionTimeMs;
    if (sessionTimeMs - state.distantSinceMs < DISTANT_POSITION_HOLD_MS) return undefined;
  }
  state.accepted = position;
  state.distantSinceMs = undefined;
  return distant || previous === position ? undefined : previous;
};

const trackRaceStart = (frame: Reader, state: RacePositionState, elapsed: unknown): void => {
  if (!isRace(frame)) state.started = false;
  else if (finite(elapsed)) {
    if (state.elapsed !== undefined) state.started ||= timerRestarted(state.elapsed, elapsed);
    state.elapsed = elapsed;
  }
};

const emitRankingChange = (
  frame: Reader, context: Parameters<typeof parked>[1], state: RacePositionState, position: number | undefined,
  elapsed: unknown, emit: Emit<"position-changed", "position-changed">,
): void => {
  if (RANKED_SESSIONS.has(frame.ok("session.session-type")) && validPosition(position)) {
    const previous = rankingChange(state, position, parked(frame, context) ? undefined : elapsed);
    if (previous !== undefined) emit("position-changed", { position, previous, scope: "lap-time" }, ["race.race-position"]);
  } else state.ranked = undefined;
};

export const positionOverallWhileRacing = defineHandler({
  event: "position-changed", method: "overall position change once the race is running, ignoring brief jumps of many places, or lap-time ranking change after an own lap in practice and qualifying",
  requires: ["race.race-position", "session.session-type", "timing.lap-number"], readiness: [],
  optional: ["timing.session-time-left-ms", "timing.total-laps", "race.is-timed-race", "timing.current-lap", "motion.speed"],
  emits: ["position-changed"],
  createState: (): RacePositionState => ({ clock: createTimedRaceClock(), started: false }),
  run({ frame, context, sessionTimeMs }, state, emit) {
    const clockRunning = stepTimedRaceClock(state.clock, frame) !== undefined;
    const lap = frame.ok("timing.lap-number");
    const elapsed = frame.ok("timing.current-lap");
    trackRaceStart(frame, state, elapsed);
    const running = isRace(frame) && (clockRunning || state.started || (finite(lap) && lap >= 2));
    const position = freshValue<number>(frame, "race.race-position");
    emitRankingChange(frame, context, state, position, elapsed, emit);
    if (!running || !validPosition(position)) {
      state.accepted = undefined;
      state.distantSinceMs = undefined;
      return;
    }
    if (parked(frame, context)) {
      state.accepted = position;
      state.distantSinceMs = undefined;
      return;
    }
    const previous = believableChange(state, position, sessionTimeMs);
    if (previous !== undefined) emit("position-changed", { position, previous, scope: "overall" }, ["race.race-position"]);
  },
});

interface LapCounts {
  currentLap: number;
  totalLaps: number;
}

const finalLapByCountStep = (frame: Reader, state: EdgeState<LapCounts | undefined>): LapCounts | null => {
  const currentLap = freshValue<number>(frame, "timing.lap-number");
  const totalLaps = freshValue<number>(frame, "timing.total-laps");
  const current: LapCounts | undefined =
    Number.isInteger(currentLap) && Number.isInteger(totalLaps) && (totalLaps as number) > 0
      ? { currentLap: currentLap as number, totalLaps: totalLaps as number }
      : undefined;
  if (!state.armed) {
    state.armed = true;
    state.previous = current;
    return null;
  }
  const previous = state.previous;
  state.previous = current;
  if (!current || !previous || current.currentLap !== current.totalLaps || previous.currentLap >= current.totalLaps) return null;
  return current;
};

export const RACE_SESSION_TYPES: ReadonlySet<unknown> = new Set(["race", "race-2", "race-3", "race-4"]);

export const finalLapByCountInF1Race = defineHandler({
  event: "final-lap", method: "lap number reaches the total lap count in an F1 race or sprint",
  requires: ["timing.lap-number", "timing.total-laps", "session.session-type"], readiness: [], optional: [],
  emits: ["final-lap"],
  createState: () => edgeState<LapCounts>(),
  run({ frame }, state, emit) {
    const counts = finalLapByCountStep(frame, state);
    if (counts === null || !RACE_SESSION_TYPES.has(frame.ok("session.session-type"))) return;
    emit("final-lap", { lap: counts.currentLap, totalLaps: counts.totalLaps }, ["timing.lap-number", "timing.total-laps", "session.session-type"]);
  },
});

export const finalLapByCountInRace = defineHandler({
  event: "final-lap", method: "lap number reaches the total lap count in a race",
  requires: [], readiness: ["session.session-state"], optional: ["timing.lap-number", "timing.total-laps", "session.session-type"],
  emits: ["final-lap"],
  createState: () => edgeState<LapCounts>(),
  run({ frame }, state, emit) {
    const counts = finalLapByCountStep(frame, state);
    if (counts === null || !isRace(frame)) return;
    emit("final-lap", { lap: counts.currentLap, totalLaps: counts.totalLaps }, ["timing.lap-number", "timing.total-laps", "session.session-type"]);
  },
});

export const raceStartAtLightsOut = defineHandler({
  event: "race-start", method: "race start timestamp appears in a race",
  requires: [], readiness: ["timing.lap-number", "timing.total-laps"], optional: ["race.race-start-at", "session.session-type"],
  emits: ["green-flag"],
  createState: () => edgeState<boolean>(),
  run({ frame }, state, emit) {
    const startedAt = freshValue<number>(frame, "race.race-start-at");
    const started = typeof startedAt === "number" && Number.isFinite(startedAt);
    if (!state.armed) {
      state.armed = true;
      state.previous = started;
      return;
    }
    const wasStarted = state.previous === true;
    state.previous = started;
    if (!started || wasStarted || !isRace(frame)) return;
    emit("green-flag", { sessionPhase: "green" }, ["race.race-start-at", "session.session-type"]);
  },
});

export interface AccPhases {
  maxPhase: number;
  preFormation: number;
  formation: number;
  running: number;
  sessionOver: number;
}

const accPhase = (frame: Reader, maxPhase: number): number | undefined => {
  const phase = freshValue<number>(frame, "session.session-state");
  return typeof phase === "number" && Number.isInteger(phase) && phase >= 1 && phase <= maxPhase ? phase : undefined;
};

interface StartState {
  phase: number;
  formationAnnounced: boolean;
  greenAnnounced: boolean;
}

type StartVariant = "pre-lights" | "green-flag";
type RaceStartEmit = Emit<"race-start", StartVariant>;

const emitStart = (variant: StartVariant | null, evidence: TelemetryVariableId[], emit: RaceStartEmit): void => {
  if (variant === "pre-lights") emit("pre-lights", { sessionPhase: "formation" }, evidence);
  else if (variant === "green-flag") emit("green-flag", { sessionPhase: "green" }, evidence);
};

const stepStart = (
  state: EdgeState<StartState | undefined>,
  phase: number,
  formation: number,
  green: number,
  variantOf: (previous: StartState) => StartVariant | null,
): StartVariant | null => {
  if (!state.armed) {
    state.armed = true;
    state.previous = { phase, formationAnnounced: phase >= formation, greenAnnounced: phase >= green };
    return null;
  }
  const previous = state.previous as StartState;
  const variant = variantOf(previous);
  previous.phase = phase;
  previous.formationAnnounced ||= phase >= formation;
  previous.greenAnnounced ||= phase >= green;
  return variant;
};

const accStartVariant = (phases: AccPhases, previous: StartState, current: number): StartVariant | null => {
  if (!previous.formationAnnounced && previous.phase === phases.preFormation && current === phases.formation) return "pre-lights";
  return !previous.greenAnnounced && previous.phase < phases.running && current === phases.running ? "green-flag" : null;
};

export const accRaceStart = (phases: AccPhases) => defineHandler({
  event: "race-start", method: "session phase enters formation or running",
  requires: ["session.session-state"], readiness: [], optional: [],
  emits: ["pre-lights", "green-flag"],
  createState: () => edgeState<StartState>(),
  run({ frame }, state, emit) {
    const current = accPhase(frame, phases.maxPhase);
    if (current === undefined) {
      state.armed = false;
      state.previous = undefined;
      return;
    }
    emitStart(stepStart(state, current, phases.formation, phases.running, (previous) => accStartVariant(phases, previous, current)), ["session.session-state"], emit);
  },
});

interface IracingPhases {
  preFormation: number;
  formation: number;
  green: number;
}

const iracingStartVariant = (phases: IracingPhases, previous: number | undefined, current: number): StartVariant | null => {
  if (previous === phases.preFormation && current === phases.formation) return "pre-lights";
  return current === phases.green && previous !== undefined ? "green-flag" : null;
};

export const iracingRaceStart = (phases: IracingPhases) => defineHandler({
  event: "race-start", method: "session state enters formation or green",
  requires: ["session.session-state", "session.session-type"], readiness: [], optional: [],
  emits: ["pre-lights", "green-flag"],
  createState: () => edgeState<number>(),
  run({ frame }, state, emit) {
    const current = freshValue<number>(frame, "session.session-state");
    if (!state.armed) {
      state.armed = true;
      state.previous = current;
      return;
    }
    const previous = state.previous;
    state.previous = current;
    if (current === undefined || !Number.isFinite(current) || Object.is(current, previous) || !isRace(frame)) return;
    emitStart(iracingStartVariant(phases, previous, current), ["session.session-state", "session.session-type"], emit);
  },
});

interface GamePhases {
  formation: number;
  green: number;
}

const gameStartVariant = (phases: GamePhases, previous: StartState, phase: number, race: boolean): StartVariant | null => {
  if (!race) return null;
  if (!previous.formationAnnounced && previous.phase < phases.formation && phase === phases.formation) return "pre-lights";
  return !previous.greenAnnounced && previous.phase < phases.green && phase === phases.green ? "green-flag" : null;
};

export const gamePhaseRaceStart = (phases: GamePhases) => defineHandler({
  event: "race-start", method: "game phase enters formation lap or green flag in a race",
  requires: [], readiness: ["timing.lap-number"], optional: ["session.game-phase", "session.session-type"],
  emits: ["pre-lights", "green-flag"],
  createState: () => edgeState<StartState>(),
  run({ frame }, state, emit) {
    const phase = enumCode(freshValue(frame, "session.game-phase"));
    if (phase === undefined) return;
    const race = RACE_SESSION_TYPES.has(frame.ok("session.session-type"));
    emitStart(stepStart(state, phase, phases.formation, phases.green, (previous) => gameStartVariant(phases, previous, phase, race)), ["session.game-phase", "session.session-type"], emit);
  },
});

interface EvoLapState {
  pit: unknown;
  lastLap: boolean | undefined;
}

const evoLapStep = (frame: Reader, state: EdgeState<EvoLapState | undefined>, readLastLap: boolean): { previous: EvoLapState; current: EvoLapState } | null => {
  const current: EvoLapState = {
    pit: frame.hasFresh("race.pit-status") ? frame.ok("race.pit-status") : undefined,
    lastLap: readLastLap && frame.hasFresh("timing.is-last-lap") ? frame.ok("timing.is-last-lap") === true : undefined,
  };
  if (!state.armed) {
    state.armed = true;
    state.previous = current;
    return null;
  }
  const previous = state.previous as EvoLapState;
  state.previous = current;
  return { previous, current };
};

const evoPitExit = ({ previous, current }: { previous: EvoLapState; current: EvoLapState }): boolean => previous.pit === "in_pit" && current.pit === "out";

export const pitExitFormation = defineHandler({
  event: "race-start", method: "pit status leaves the box straight onto the grid in a race",
  requires: ["race.pit-status", "session.session-type"], readiness: ["timing.is-last-lap"], optional: [],
  emits: ["pre-lights"],
  createState: () => edgeState<EvoLapState>(),
  run({ frame }, state, emit) {
    const step = evoLapStep(frame, state, false);
    if (step === null || !isRace(frame) || !evoPitExit(step)) return;
    emit("pre-lights", { sessionPhase: "formation" }, ["race.pit-status", "session.session-type"]);
  },
});

const LEADER_FINAL_LAP_SHARE = 0.95;
const FIELD_FINAL_LAP_SHARE = 0.5;

/**
 * Whether the lap just started ends the race. The leader finishes on the lap the clock runs out; everyone else
 * finishes on the lap the leader does, which only holds for sure when little time is left at the line.
 */
const clockEndsThisLap = (frame: Reader, remainingMs: number | undefined): boolean => {
  const lastLap = frame.ok("timing.last-lap");
  if (remainingMs === undefined || !finite(lastLap) || lastLap <= 0) return false;
  const share = freshValue(frame, "race.race-position") === 1 ? LEADER_FINAL_LAP_SHARE : FIELD_FINAL_LAP_SHARE;
  return remainingMs / 1000 < lastLap * share;
};

export interface EvoFinalLapState extends EdgeState<EvoLapState | undefined> {
  clock: TimedRaceClock;
  lap?: number;
  announcedLap?: number;
  leaderFinished: boolean;
}

export const createEvoFinalLapState = (): EvoFinalLapState => ({ ...edgeState<EvoLapState>(), clock: createTimedRaceClock(), leaderFinished: false });

/** True when this lap directly follows the previous one. */
const followLap = (state: EvoFinalLapState, lap: number | undefined): boolean => {
  const started = lap !== undefined && state.lap !== undefined && lap === state.lap + 1;
  if (lap !== undefined && state.lap !== undefined && lap < state.lap) state.leaderFinished = false;
  state.lap = lap;
  return started;
};

export const lapStartedOnClock = (frame: Reader, state: EvoFinalLapState, lap: number | undefined): boolean => {
  const remainingMs = stepTimedRaceClock(state.clock, frame);
  const started = followLap(state, lap);
  const lastLapWithTimeUp = state.clock.expired && !state.leaderFinished;
  state.leaderFinished ||= frame.ok("timing.is-last-lap") === true;
  return started && (lastLapWithTimeUp || clockEndsThisLap(frame, remainingMs));
};

const unannouncedFlag = (step: NonNullable<ReturnType<typeof evoLapStep>>, lap: number | undefined, announcedLap: number | undefined): boolean =>
  step.previous.lastLap === false && step.current.lastLap === true && (lap === undefined || lap !== announcedLap);

const emitFlaggedFinalLap = (frame: Reader, lap: number | undefined, emit: Emit<"final-lap", "final-lap">): void => {
  const totalLaps = frame.ok("timing.total-laps");
  if (Number.isInteger(lap) && Number.isInteger(totalLaps) && (totalLaps as number) > 0) {
    emit("final-lap", { lap: lap as number, totalLaps: totalLaps as number }, ["timing.is-last-lap", "session.session-type", "timing.lap-number", "timing.total-laps"]);
  } else {
    emit("final-lap", {}, ["timing.is-last-lap", "session.session-type"]);
  }
};

export const lastLapFlagRaised = defineHandler({
  event: "final-lap", method: "last lap by race clock at the line, otherwise the last-lap flag, in a race",
  requires: ["race.pit-status", "session.session-type", "timing.is-last-lap"], readiness: [],
  optional: ["timing.lap-number", "timing.total-laps", "timing.session-time-left-ms", "race.is-timed-race", "timing.last-lap", "race.race-position"],
  emits: ["final-lap"],
  createState: createEvoFinalLapState,
  run({ frame }, state, emit) {
    const step = evoLapStep(frame, state, true);
    const lap = frame.ok<number>("timing.lap-number");
    const byClock = lapStartedOnClock(frame, state, Number.isInteger(lap) ? lap : undefined);
    if (step === null || !isRace(frame) || evoPitExit(step) || step.current.pit === "in_pit") return;
    if (byClock) {
      state.announcedLap = lap;
      emit("final-lap", { lap: lap as number }, ["timing.session-time-left-ms", "timing.last-lap", "timing.lap-number", "session.session-type"]);
      return;
    }
    if (!unannouncedFlag(step, lap, state.announcedLap)) return;
    emitFlaggedFinalLap(frame, lap, emit);
  },
});

const LEADER_WHITE_LAG_MS = 2_000;

interface WhiteFlagLapState {
  lap?: number;
  crossedAtMs?: number;
  white?: boolean;
  announced: boolean;
}

const restartWhiteFlagLap = (state: WhiteFlagLapState): void => {
  state.lap = undefined;
  state.crossedAtMs = undefined;
  state.white = undefined;
  state.announced = false;
};

const justCrossedAsLeader = (state: WhiteFlagLapState, leads: boolean, sessionTimeMs: number): boolean =>
  leads && state.crossedAtMs !== undefined && sessionTimeMs - state.crossedAtMs <= LEADER_WHITE_LAG_MS;

/** The white flag comes out when the leader starts the last lap; anyone else starts theirs at their own next crossing. */
const whiteFlagLapStarted = (state: WhiteFlagLapState, lap: number, white: boolean, leads: boolean, sessionTimeMs: number): boolean => {
  if (state.lap !== undefined && lap < state.lap) restartWhiteFlagLap(state);
  const crossed = state.lap !== undefined && lap > state.lap;
  const rose = state.white === false && white;
  state.lap = lap;
  state.white = white;
  if (crossed) state.crossedAtMs = sessionTimeMs;
  return white && (crossed || (rose && justCrossedAsLeader(state, leads, sessionTimeMs)));
};

export const finalLapOnWhiteFlagCrossing = (flags: { whiteBit: number; checkeredBit: number }) => defineHandler({
  event: "final-lap", method: "own line crossing under the white session flag in a race",
  requires: [], readiness: ["session.session-state"], optional: ["session.session-flags", "session.session-type", "timing.lap-number", "race.race-position"],
  emits: ["final-lap"],
  createState: (): WhiteFlagLapState => ({ announced: false }),
  run({ frame, sessionTimeMs }, state, emit) {
    if (!isRace(frame)) return restartWhiteFlagLap(state);
    const bits = freshValue<number>(frame, "session.session-flags");
    const lap = freshValue<number>(frame, "timing.lap-number");
    if (!finite(bits) || !finite(lap) || !Number.isInteger(lap)) return;
    const started = whiteFlagLapStarted(state, lap, (bits & flags.whiteBit) !== 0, freshValue<number>(frame, "race.race-position") === 1, sessionTimeMs);
    if (!started || state.announced || (bits & flags.checkeredBit) !== 0) return;
    state.announced = true;
    emit("final-lap", { lap }, ["session.session-flags", "session.session-type", "timing.lap-number"]);
  },
});

type PitMode = "pit-status" | "pit-road" | "none";

interface LapSnapshot {
  lap: unknown;
  valid: unknown;
  bestTime?: number;
  lastTime?: number;
  lastSeen?: number;
  elapsed?: number;
  /** Seen from its first frame and never on pit road, so the lap clock at the line is a real lap time. */
  measurable?: boolean;
  pending?: PendingLap;
}

interface PendingLap {
  previous: LapSnapshot;
  lap: number;
  staleTime: number | undefined;
  sinceMs: number;
}

interface LapOutcome {
  payload: { lap: number; time: number; improvement?: "personal-best" | "faster"; invalid?: true };
  evidence: TelemetryVariableId[];
}

const PACE_UPDATE_MIN_DELTA_S = 0.05;
const PACE_UPDATE_MAX_DELTA_RATIO = 0.2;
const MID_LAP_FRACTION = 0.5;
const LATE_LAST_LAP_WINDOW_MS = 10_000;
const MEASURED_LAP_DELAY_MS = 2_000;

const lapImprovement = (previous: LapSnapshot, time: number): "personal-best" | "faster" | undefined => {
  if (previous.valid === false) return undefined;
  if (previous.bestTime !== undefined && time < previous.bestTime) return "personal-best";
  return previous.lastTime !== undefined && time < previous.lastTime ? "faster" : undefined;
};

const completedLap = (previous: LapSnapshot, current: LapSnapshot, lap: number, time: number, evidence: TelemetryVariableId[]): LapOutcome => {
  const valid = previous.valid !== false;
  const improvement = lapImprovement(previous, time);
  const newBest = valid && (previous.bestTime === undefined || time < previous.bestTime);
  current.lastTime = valid ? time : undefined;
  current.bestTime = newBest ? time : previous.bestTime;
  return { payload: improvement ? { lap, time, improvement } : { lap, time }, evidence };
};

const nextSnapshot = (frame: Reader, previous: LapSnapshot | undefined, lap: unknown, last: unknown, newLap: boolean): LapSnapshot => {
  const base: Partial<LapSnapshot> = previous ?? {};
  const elapsed = frame.ok("timing.current-lap");
  return {
    lap,
    valid: frame.ok("timing.current-lap-valid"),
    bestTime: base.bestTime,
    lastTime: base.lastTime,
    lastSeen: finite(last) ? last : undefined,
    elapsed: finite(elapsed) ? elapsed : undefined,
    measurable: (newLap || (base.measurable === true && lap === base.lap)) && frame.ok("race.on-pit-road") !== true,
    pending: newLap ? undefined : base.pending,
  };
};

const COMPLETED_LAP_EVIDENCE: Record<PitMode, readonly TelemetryVariableId[]> = {
  none: ["timing.lap-number", "timing.last-lap"],
  "pit-road": ["timing.lap-number", "timing.last-lap", "race.on-pit-road"],
  "pit-status": ["timing.lap-number", "timing.last-lap", "race.pit-status"],
};

// LMU publishes no time (0) for an invalid lap, so its time comes from the lap clock just before the line.
const measuredLap = (pending: PendingLap, current: LapSnapshot, last: unknown): LapOutcome | null => {
  const time = pending.previous.measurable ? pending.previous.elapsed : undefined;
  if (time === undefined || time <= 0) return null;
  current.lastTime = undefined;
  const invalid = finite(last) && last <= 0;
  return {
    payload: invalid ? { lap: pending.lap, time, invalid } : { lap: pending.lap, time },
    evidence: ["timing.lap-number", "timing.last-lap", "timing.current-lap", "race.on-pit-road"],
  };
};

const pitBlocksCompletion = (mode: PitMode, frame: Reader): boolean =>
  mode === "pit-road" ? frame.ok("race.on-pit-road") === true : mode === "pit-status" && isPitStatus(frame.ok("race.pit-status"));

// Some games (LMU) publish the finished lap's time a few frames after the lap number ticks, so the
// lap stays pending until last-lap moves off the value it showed before the line.
const resolvePendingLap = (mode: PitMode, current: LapSnapshot, last: unknown, sessionTimeMs: number, measureUntimed: boolean): LapOutcome | null => {
  const pending = current.pending;
  if (!pending) return null;
  if (finite(last) && last > 0 && last !== pending.staleTime) {
    current.pending = undefined;
    return completedLap(pending.previous, current, pending.lap, last, [...COMPLETED_LAP_EVIDENCE[mode]]);
  }
  const waitedMs = sessionTimeMs - pending.sinceMs;
  const measured = measureUntimed && waitedMs > MEASURED_LAP_DELAY_MS ? measuredLap(pending, current, last) : null;
  if (measured || waitedMs > LATE_LAST_LAP_WINDOW_MS) current.pending = undefined;
  return measured;
};

const isNewLap = (lap: unknown, previousLap: unknown): boolean => finite(lap) && finite(previousLap) && lap > previousLap;

const dropPendingOnRewind = (current: LapSnapshot, previousLap: unknown): void => {
  if (finite(current.lap) && finite(previousLap) && current.lap < previousLap) current.pending = undefined;
};

interface LapTimesOptions {
  lapOffset?: number;
  dropOnRewind?: boolean;
  measureUntimed?: boolean;
}

const lapTimesStep = (mode: PitMode, frame: Reader, sessionTimeMs: number, state: EdgeState<LapSnapshot | undefined>, options: LapTimesOptions = {}): LapOutcome | null => {
  const lap = frame.ok("timing.lap-number");
  const last = frame.ok("timing.last-lap");
  const previous = state.previous;
  const newLap = isNewLap(lap, previous?.lap);
  const current = nextSnapshot(frame, previous, lap, last, newLap);
  state.previous = current;
  if (!state.armed) {
    state.armed = true;
    return null;
  }
  if (options.dropOnRewind) dropPendingOnRewind(current, previous?.lap);
  if (newLap && !pitBlocksCompletion(mode, frame)) {
    current.pending = { previous: previous!, lap: (previous!.lap as number) + (options.lapOffset ?? 0), staleTime: previous!.lastSeen, sinceMs: sessionTimeMs };
  }
  return resolvePendingLap(mode, current, last, sessionTimeMs, options.measureUntimed === true);
};

const emitLapTime = (outcome: LapOutcome | null, emit: Emit<"lap-time", "lap-completed">): void => {
  if (outcome) emit("lap-completed", outcome.payload, outcome.evidence);
};

interface PaceState {
  lap?: number;
  fraction?: number;
  elapsed?: number;
  clean: boolean;
  /** Set once the lap timer restarts within a lap number, as it does when the race starts on lap one. */
  cleanSinceRestart?: boolean;
  midLapTime?: number;
  referenceTime?: number;
}

const lapIsClean = (mode: PitMode, frame: Reader): boolean =>
  frame.ok("timing.current-lap-valid") !== false
  && !(mode === "pit-road" && frame.ok("race.on-pit-road") === true)
  && !isPitStatus(frame.ok("race.pit-status"));

const startPaceLap = (state: PaceState, lap: number): void => {
  const finishedCleanly = state.lap === lap - 1 && state.clean;
  state.referenceTime = finishedCleanly ? state.midLapTime : undefined;
  state.midLapTime = undefined;
  state.cleanSinceRestart = undefined;
  state.clean = true;
  state.lap = lap;
};

const midLapElapsed = (frame: Reader, previousFraction: number | undefined, fraction: number | undefined): number | undefined => {
  const elapsed = frame.ok("timing.current-lap");
  if (previousFraction === undefined || fraction === undefined || !finite(elapsed) || elapsed <= 0) return undefined;
  return previousFraction < MID_LAP_FRACTION && fraction >= MID_LAP_FRACTION ? elapsed : undefined;
};

const paceDelta = (elapsed: number, reference: number | undefined): number | null => {
  if (reference === undefined) return null;
  const delta = elapsed - reference;
  const comparable = Math.abs(delta) <= reference * PACE_UPDATE_MAX_DELTA_RATIO;
  return comparable && Math.abs(delta) >= PACE_UPDATE_MIN_DELTA_S ? delta : null;
};

const trackLapTimer = (frame: Reader, state: PaceState): void => {
  const timer = frame.ok("timing.current-lap");
  if (finite(timer)) {
    if (state.elapsed !== undefined && timerRestarted(state.elapsed, timer) && state.referenceTime === undefined) state.cleanSinceRestart = true;
    state.elapsed = timer;
  }
};

const trackCleanLap = (mode: PitMode, frame: Reader, state: PaceState): void => {
  const clean = lapIsClean(mode, frame);
  state.clean &&= clean;
  if (state.cleanSinceRestart !== undefined) state.cleanSinceRestart &&= clean;
};

/** A restarted lap timer allows one more mid-lap reading within the same lap number. */
const claimMidLap = (state: PaceState): boolean => {
  if (state.cleanSinceRestart === undefined) return state.midLapTime === undefined;
  state.clean = state.cleanSinceRestart;
  state.cleanSinceRestart = undefined;
  return true;
};

const paceStep = (mode: PitMode, frame: Reader, state: PaceState, emit: Emit<"pace-update", "pace-update">): void => {
  const lap = frame.ok("timing.lap-number");
  if (!finite(lap)) return;
  if (lap !== state.lap) startPaceLap(state, lap);
  trackLapTimer(frame, state);
  trackCleanLap(mode, frame, state);
  const rawFraction = frame.ok("timing.lap-fraction");
  const fraction = finite(rawFraction) ? rawFraction : undefined;
  const elapsed = midLapElapsed(frame, state.fraction, fraction);
  state.fraction = fraction;
  if (elapsed === undefined || !claimMidLap(state)) return;
  state.midLapTime = elapsed;
  const delta = state.clean ? paceDelta(elapsed, state.referenceTime) : null;
  if (delta !== null) emit("pace-update", { lap, deltaMs: Math.round(delta * 1000) }, ["timing.lap-fraction", "timing.current-lap"]);
};

const createPaceState = (): PaceState => ({ clean: true });

const countingInvalidLaps = (frame: Reader): Reader =>
  ({ hasFresh: (id) => frame.hasFresh(id), ok: <T>(id: string) => id === "timing.current-lap-valid" ? undefined : frame.ok<T>(id) });

/** Track cuts leave a race lap's time standing; elsewhere an invalid lap has no time. */
const countingInvalidRaceLaps = (frame: Reader): Reader => isRace(frame) ? countingInvalidLaps(frame) : frame;

const lapSnapshotState = () => edgeState<LapSnapshot>();

export const lapTimeSkippingPitStatus = defineHandler({
  event: "lap-time", method: "completed lap time, skipped when pit status is set",
  requires: ["timing.lap-number", "timing.last-lap", "race.pit-status"], readiness: [],
  optional: ["timing.current-lap-valid"],
  emits: ["lap-completed"],
  createState: lapSnapshotState,
  run({ frame, sessionTimeMs }, state, emit) { emitLapTime(lapTimesStep("pit-status", frame, sessionTimeMs, state), emit); },
});

export const lapTimeCountingInvalidRaceLaps = defineHandler({
  event: "lap-time", method: "completed lap time, skipped when pit status is set, comparing invalid laps in a race",
  requires: ["timing.lap-number", "timing.last-lap", "race.pit-status"], readiness: [],
  optional: ["timing.current-lap-valid", "session.session-type"],
  emits: ["lap-completed"],
  createState: lapSnapshotState,
  run({ frame, sessionTimeMs }, state, emit) { emitLapTime(lapTimesStep("pit-status", countingInvalidRaceLaps(frame), sessionTimeMs, state), emit); },
});

export const lapTimeSkippingPitRoad = defineHandler({
  event: "lap-time", method: "completed lap time, skipped when on pit road",
  requires: ["timing.lap-number", "timing.last-lap"], readiness: [],
  optional: ["timing.current-lap-valid", "race.on-pit-road"],
  emits: ["lap-completed"],
  createState: lapSnapshotState,
  run({ frame, sessionTimeMs }, state, emit) { emitLapTime(lapTimesStep("pit-road", frame, sessionTimeMs, state), emit); },
});

export const lapTimeIgnoringPit = (lapOffset: number) => defineHandler({
  event: "lap-time", method: "completed lap time, on or off pit road",
  requires: ["timing.lap-number", "timing.last-lap"], readiness: [],
  optional: ["timing.current-lap-valid"],
  emits: ["lap-completed"],
  createState: lapSnapshotState,
  run({ frame, sessionTimeMs }, state, emit) { emitLapTime(lapTimesStep("none", frame, sessionTimeMs, state, { lapOffset, dropOnRewind: true }), emit); },
});

export const lapTimeMeasuringUntimedLaps = defineHandler({
  event: "lap-time", method: "completed lap time, from the lap clock when no time is published, skipped when on pit road",
  requires: ["timing.lap-number", "timing.last-lap"], readiness: [],
  optional: ["timing.current-lap-valid", "timing.current-lap", "race.on-pit-road"],
  emits: ["lap-completed"],
  createState: lapSnapshotState,
  run({ frame, sessionTimeMs }, state, emit) { emitLapTime(lapTimesStep("pit-road", frame, sessionTimeMs, state, { dropOnRewind: true, measureUntimed: true }), emit); },
});

export const paceUpdateSkippingPitStatus = defineHandler({
  event: "pace-update", method: "mid-lap pace against last lap, skipped when either lap was invalid or pit status was set",
  requires: ["timing.lap-number", "race.pit-status"], readiness: [],
  optional: ["timing.lap-fraction", "timing.current-lap-valid", "timing.current-lap"],
  emits: ["pace-update"],
  createState: createPaceState,
  run({ frame }, state, emit) { paceStep("pit-status", frame, state, emit); },
});

export const paceUpdateCountingInvalidLaps = defineHandler({
  event: "pace-update", method: "mid-lap pace against last lap, skipped when pit status was set",
  requires: ["timing.lap-number", "race.pit-status"], readiness: [],
  optional: ["timing.lap-fraction", "timing.current-lap"],
  emits: ["pace-update"],
  createState: createPaceState,
  run({ frame }, state, emit) { paceStep("pit-status", countingInvalidLaps(frame), state, emit); },
});

export const paceUpdateSkippingPitRoad = defineHandler({
  event: "pace-update", method: "mid-lap pace against last lap, skipped when either lap was invalid or on pit road",
  requires: ["timing.lap-number"], readiness: [],
  optional: ["timing.lap-fraction", "timing.current-lap-valid", "timing.current-lap", "race.on-pit-road", "race.pit-status"],
  emits: ["pace-update"],
  createState: createPaceState,
  run({ frame }, state, emit) { paceStep("pit-road", frame, state, emit); },
});

const TIME_MILESTONES_SECONDS = [900, 600, 300, 120, 60] as const;

interface RaceTimeState {
  nextMilestone: number;
}

const clockValid = (active: boolean, remainingSeconds: number | undefined): remainingSeconds is number =>
  active && remainingSeconds !== undefined && Number.isFinite(remainingSeconds) && remainingSeconds >= 0;

const advanceMilestones = (previous: RaceTimeState, remainingSeconds: number): number | undefined => {
  let milestoneSeconds: number | undefined;
  while (previous.nextMilestone < TIME_MILESTONES_SECONDS.length && remainingSeconds <= TIME_MILESTONES_SECONDS[previous.nextMilestone]!) {
    milestoneSeconds = TIME_MILESTONES_SECONDS[previous.nextMilestone++];
  }
  return milestoneSeconds;
};

const raceTimeStep = (state: EdgeState<RaceTimeState | undefined>, active: boolean, remainingSeconds: number | undefined): { remainingSeconds: number; milestoneSeconds: number } | null => {
  if (!clockValid(active, remainingSeconds)) {
    state.armed = false;
    state.previous = undefined;
    return null;
  }
  const baseline = !state.armed;
  if (baseline) {
    state.armed = true;
    state.previous = { nextMilestone: 0 };
  }
  const milestoneSeconds = advanceMilestones(state.previous as RaceTimeState, remainingSeconds);
  if (baseline || milestoneSeconds === undefined || remainingSeconds === 0) return null;
  return { remainingSeconds, milestoneSeconds };
};

const isRaceOn = (frame: Reader): boolean => {
  const raceOn = freshValue<unknown>(frame, "race.is-race-on");
  return raceOn === true || raceOn === 1;
};

const emitRaceTime = (
  emit: Emit<"race-time-remaining", "race-time-remaining">,
  step: { remainingSeconds: number; milestoneSeconds: number },
  evidence: TelemetryVariableId[],
): void => {
  emit(
    "race-time-remaining",
    { remainingSeconds: step.remainingSeconds, milestoneSeconds: step.milestoneSeconds, minutesRemaining: step.milestoneSeconds / 60 },
    evidence,
  );
};

export const accRaceTime = (phases: { running: number }) => defineHandler({
  event: "race-time-remaining", method: "session clock crosses a time milestone in a running race",
  requires: ["timing.session-time-remain", "race.is-race-on", "session.session-type"], readiness: [], optional: ["session.session-state"],
  emits: ["race-time-remaining"],
  createState: () => edgeState<RaceTimeState>(),
  run({ frame }, state, emit) {
    const nativePhase = freshValue<number>(frame, "session.session-state");
    const remainingSeconds = freshValue<number>(frame, "timing.session-time-remain");
    const active = isRaceOn(frame) && freshValue<string>(frame, "session.session-type") === "race" && (nativePhase === undefined || nativePhase === phases.running);
    const step = raceTimeStep(state, active, typeof remainingSeconds === "number" ? remainingSeconds : undefined);
    if (step === null) return;
    emitRaceTime(emit, step, nativePhase === undefined
      ? ["timing.session-time-remain", "race.is-race-on", "session.session-type"]
      : ["timing.session-time-remain", "race.is-race-on", "session.session-type", "session.session-state"]);
  },
});

export const sessionClockInTimeLimitedRace = (phases: { racing: number }) => defineHandler({
  event: "race-time-remaining", method: "session clock crosses a time milestone in a running race with a time limit and no lap limit",
  requires: ["timing.session-time-remain", "race.is-race-on", "session.session-type", "session.session-state"], readiness: [], optional: ["timing.total-laps"],
  emits: ["race-time-remaining"],
  createState: () => edgeState<RaceTimeState>(),
  run({ frame }, state, emit) {
    const active = isRaceOn(frame) && isRace(frame) && frame.ok("session.session-state") === phases.racing && lapLimit(frame) === undefined;
    const step = raceTimeStep(state, active, limitedSessionSeconds(frame));
    if (step !== null) emitRaceTime(emit, step, ["timing.session-time-remain", "race.is-race-on", "session.session-type", "session.session-state"]);
  },
});

export const timedRaceMillisecondClock = defineHandler({
  event: "race-time-remaining", method: "millisecond session clock crosses a time milestone in a race run to time",
  requires: ["timing.session-time-left-ms", "race.is-timed-race", "race.is-race-on"], readiness: [],
  optional: ["timing.total-laps", "timing.lap-number", "session.session-type", "race.pit-status"],
  emits: ["race-time-remaining"],
  createState: () => ({ ...edgeState<RaceTimeState>(), clock: createTimedRaceClock() }),
  run({ frame }, state, emit) {
    const remainingMs = stepTimedRaceClock(state.clock, frame);
    const race = frame.ok("race.is-timed-race") === true || isRace(frame);
    const step = raceTimeStep(state, isRaceOn(frame) && race, remainingMs === undefined ? undefined : remainingMs / 1000);
    if (step === null || frame.ok("race.pit-status") === "in_pit") return;
    emitRaceTime(emit, step, ["timing.session-time-left-ms", "race.is-timed-race", "race.is-race-on"]);
  },
});

const WINNER_FLAG_LAG_MS = 3_000;

interface FlagFinishState {
  lap: number | undefined;
  lapChangedMs: number | undefined;
  finished: boolean;
}

const racePosition = (frame: Reader, id: PositionId = "race.race-position"): number | undefined => {
  const value = freshValue<number>(frame, id);
  return Number.isInteger(value) && (value as number) >= 1 ? value as number : undefined;
};

const emitRaceFinished = (
  emit: Emit<"race-finished", "race-finished">, position: number | undefined, evidence: TelemetryVariableId[], positionId: PositionId = "race.race-position",
): void => {
  emit(
    "race-finished",
    position === undefined ? {} : { position },
    position === undefined ? evidence : [...evidence, positionId],
  );
};

const trackLapCrossing = (previous: FlagFinishState, lap: number | undefined, sessionTimeMs: number, checkered: boolean | undefined): boolean => {
  const crossed = lap !== undefined && previous.lap !== undefined && lap > previous.lap;
  previous.lap = lap;
  if (crossed) previous.lapChangedMs = sessionTimeMs;
  if (checkered === false) previous.finished = false;
  return crossed;
};

const winnerCrossing = (previous: FlagFinishState, position: number | undefined, sessionTimeMs: number): boolean =>
  position === 1 && previous.lapChangedMs !== undefined && sessionTimeMs - previous.lapChangedMs <= WINNER_FLAG_LAG_MS;

const checkeredFinishStep = (
  frame: Reader,
  sessionTimeMs: number,
  state: EdgeState<FlagFinishState | undefined>,
  checkered: boolean | undefined,
): { position: number | undefined } | null => {
  const lapValue = freshValue<number>(frame, "timing.lap-number");
  const lap = Number.isInteger(lapValue) ? lapValue : undefined;
  if (!state.armed) {
    state.armed = true;
    state.previous = { lap, lapChangedMs: undefined, finished: false };
    return null;
  }
  const previous = state.previous as FlagFinishState;
  const crossed = trackLapCrossing(previous, lap, sessionTimeMs, checkered);
  if (previous.finished || checkered !== true || !isRace(frame)) return null;
  const position = racePosition(frame);
  if (!crossed && !winnerCrossing(previous, position, sessionTimeMs)) return null;
  previous.finished = true;
  return { position };
};

const flagStatusCheckered = (frame: Reader): boolean | undefined => {
  const flag = freshValue<string>(frame, "race.flag-status");
  return flag === undefined ? undefined : flag === "checkered";
};

export const raceFinishedOnCheckeredFlagStatus = defineHandler({
  event: "race-finished", method: "checkered flag status plus the player's own line crossing",
  requires: ["race.flag-status", "timing.lap-number", "session.session-type", "race.race-position"], readiness: [], optional: [],
  emits: ["race-finished"],
  createState: () => edgeState<FlagFinishState>(),
  run({ frame, sessionTimeMs }, state, emit) {
    const step = checkeredFinishStep(frame, sessionTimeMs, state, flagStatusCheckered(frame));
    if (step !== null) emitRaceFinished(emit, step.position, ["race.flag-status", "timing.lap-number", "session.session-type"]);
  },
});

export const raceFinishedOnCheckeredFlagStatusGatedBySessionState = defineHandler({
  event: "race-finished", method: "checkered flag status plus the player's own line crossing, gated by session state",
  requires: [], readiness: ["session.session-state"],
  optional: ["race.flag-status", "timing.lap-number", "session.session-type", "race.race-position"],
  emits: ["race-finished"],
  createState: () => edgeState<FlagFinishState>(),
  run({ frame, sessionTimeMs }, state, emit) {
    const step = checkeredFinishStep(frame, sessionTimeMs, state, flagStatusCheckered(frame));
    if (step !== null) emitRaceFinished(emit, step.position, ["race.flag-status", "timing.lap-number", "session.session-type"]);
  },
});

export const raceFinishedInClassOnCheckeredSessionFlag = (flags: { checkeredBit: number }) => defineHandler({
  event: "race-finished", method: "checkered session flag bit plus the player's own line crossing, with class position",
  requires: ["session.session-flags", "timing.lap-number", "session.session-type", "race.race-position", "race.player-class-position"], readiness: [], optional: [],
  emits: ["race-finished"],
  createState: () => edgeState<FlagFinishState>(),
  run({ frame, sessionTimeMs }, state, emit) {
    const bits = freshValue<number>(frame, "session.session-flags");
    const checkered = typeof bits === "number" && Number.isFinite(bits) ? (bits & flags.checkeredBit) !== 0 : undefined;
    const step = checkeredFinishStep(frame, sessionTimeMs, state, checkered);
    if (step === null) return;
    emitRaceFinished(emit, racePosition(frame, "race.player-class-position"), ["session.session-flags", "timing.lap-number", "session.session-type"], "race.player-class-position");
  },
});

const statusFinishStep = (frame: Reader, state: EdgeState<boolean | undefined>, statusId: string, finishedCode: number): { position: number | undefined } | null => {
  const status = enumCode(freshValue(frame, statusId));
  const finished = status === undefined ? undefined : status === finishedCode;
  if (!state.armed) {
    state.armed = true;
    state.previous = finished;
    return null;
  }
  const previous = state.previous;
  if (finished !== undefined) state.previous = finished;
  if (finished !== true || previous !== false || !isRace(frame)) return null;
  return { position: racePosition(frame) };
};

export const raceFinishedOnResultStatus = (status: { finishedCode: number }) => defineHandler({
  event: "race-finished", method: "own result status flips to finished",
  requires: ["race.result-status", "session.session-type", "race.race-position"], readiness: [], optional: [],
  emits: ["race-finished"],
  createState: () => edgeState<boolean>(),
  run({ frame }, state, emit) {
    const step = statusFinishStep(frame, state, "race.result-status", status.finishedCode);
    if (step !== null) emitRaceFinished(emit, step.position, ["race.result-status", "session.session-type"]);
  },
});

export const raceFinishedOnFinishStatus = (status: { finishedCode: number }) => defineHandler({
  event: "race-finished", method: "own finish status flips to finished",
  requires: ["race.finish-status", "session.session-type", "race.race-position"], readiness: [], optional: [],
  emits: ["race-finished"],
  createState: () => edgeState<boolean>(),
  run({ frame }, state, emit) {
    const step = statusFinishStep(frame, state, "race.finish-status", status.finishedCode);
    if (step !== null) emitRaceFinished(emit, step.position, ["race.finish-status", "session.session-type"]);
  },
});

interface SessionEndState {
  phase: number;
  ended: boolean;
}

export const accSessionOver = (phases: AccPhases) => defineHandler({
  event: "session-ended", method: "session phase reaches a terminal phase after running",
  requires: ["session.session-state"], readiness: [], optional: [],
  emits: ["session-ended"],
  createState: () => edgeState<SessionEndState>(),
  run({ frame }, state, emit) {
    const current = accPhase(frame, phases.maxPhase);
    if (current === undefined) {
      state.armed = false;
      state.previous = undefined;
      return;
    }
    const ended = current >= phases.sessionOver;
    if (!state.armed) {
      state.armed = true;
      state.previous = { phase: current, ended };
      return;
    }
    const previous = state.previous as SessionEndState;
    const announce = ended && !previous.ended && previous.phase >= phases.running;
    previous.phase = current;
    previous.ended ||= ended;
    if (announce) emit("session-ended", { sessionPhase: "finished" }, ["session.session-state"]);
  },
});
