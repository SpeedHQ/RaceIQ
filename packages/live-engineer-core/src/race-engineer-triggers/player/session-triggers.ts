import type { RaceEngineerTriggerFunction, RaceEngineerTriggerResultV1 } from "../contracts";
import { createPreviousValueState, type PreviousValueState } from "../common";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";

export type SessionTriggerState = PreviousValueState;

// ACC broadcast phases are native values: Session=5, SessionOver=6.
const sessionPhase = (frame: Parameters<RaceEngineerTriggerFunction<SessionTriggerState>>[0]["frame"]): number | undefined => {
  const maximum = frame.simulator === "acc" ? 8 : undefined;
  const phase = frame.hasFresh("session.session-state") ? frame.ok<number>("session.session-state") : undefined;
  return maximum !== undefined && typeof phase === "number" && Number.isInteger(phase) && phase >= 1 && phase <= maximum
    ? phase
    : undefined;
};

interface StartState {
  phase: number;
  formationAnnounced: boolean;
  greenAnnounced: boolean;
}

interface EvoLapState {
  pit: unknown;
  lastLap: boolean | undefined;
}

interface RaceTimeState {
  nextMilestone: number;
}

const TIME_MILESTONES_SECONDS = [900, 600, 300, 120, 60] as const;

interface SessionEndState {
  phase: number;
  ended: boolean;
}

const WINNER_FLAG_LAG_MS = 3_000;

type SessionFrame = Parameters<RaceEngineerTriggerFunction<SessionTriggerState>>[0]["frame"];

const freshValue = <T>(frame: SessionFrame, id: string): T | undefined => (frame.hasFresh(id) ? frame.ok<T>(id) : undefined);

const isValidPreviousPosition = (previous: unknown): previous is number => typeof previous === "number" && Number.isInteger(previous) && previous >= 1;

const positionChanged = (current: number, previous: unknown, evidenceSemanticIds: TelemetryVariableId[]): RaceEngineerTriggerResultV1 => ({
  eventKey: "position-changed",
  severity: "info",
  payload: isValidPreviousPosition(previous) ? { position: current, previous } : { position: current },
  evidenceSemanticIds,
});

const lmuPosition = (frame: SessionFrame, current: number, previous: unknown): RaceEngineerTriggerResultV1 => {
  const overall = freshValue<unknown[]>(frame, "race.competitor.position");
  const inClass = freshValue<unknown[]>(frame, "race.competitor.class-position");
  if (!Array.isArray(overall) || !Array.isArray(inClass) || overall.length === 0 || overall.length !== inClass.length || !overall.every((value, index) => Object.is(value, inClass[index]))) return null;
  return positionChanged(current, previous, ["race.race-position", "race.competitor.position", "race.competitor.class-position"]);
};

const overallScopePosition = (current: number, previous: unknown): RaceEngineerTriggerResultV1 => {
  if (!isValidPreviousPosition(previous)) return null;
  return {
    eventKey: "position-changed",
    severity: "info",
    payload: { position: current, previous, scope: "overall" },
    evidenceSemanticIds: ["race.race-position"],
  };
};

const classScopedPosition = (frame: SessionFrame, current: number, previous: unknown): RaceEngineerTriggerResultV1 => {
  const playerClass = freshValue<unknown>(frame, "identity.player-car-class-id");
  const competitorClasses = freshValue<unknown[]>(frame, "race.competitor.car-class-id");
  if (playerClass === undefined || !Array.isArray(competitorClasses) || competitorClasses.length === 0 || !competitorClasses.every((value) => Object.is(value, playerClass))) return null;
  return positionChanged(current, previous, ["race.race-position", "identity.player-car-class-id", "race.competitor.car-class-id"]);
};

const position: RaceEngineerTriggerFunction<SessionTriggerState> = (input, state): RaceEngineerTriggerResultV1 => {
  const { frame } = input;
  const current = freshValue<number>(frame, "race.race-position");
  if (!state.armed) {
    state.armed = true;
    state.previous = current;
    return null;
  }
  const previous = state.previous;
  state.previous = current;
  if (current === undefined || !Number.isInteger(current) || current < 1 || Object.is(current, previous)) return null;
  if (frame.simulator === "lmu") return lmuPosition(frame, current, previous);
  if (frame.simulator === "fm-2023" || frame.simulator === "ams2") return overallScopePosition(current, previous);
  return classScopedPosition(frame, current, previous);
};

type SessionTrigger = RaceEngineerTriggerFunction<SessionTriggerState>;

// Runs every sub-trigger each frame so each keeps its own edge state; one frame can raise several callouts.
const combine = (triggers: readonly SessionTrigger[]): SessionTrigger => (input, state) => {
  const parts = (state.previous ??= triggers.map(createPreviousValueState)) as SessionTriggerState[];
  state.armed = true;
  const drafts = triggers.flatMap((trigger, index) => {
    const result = trigger(input, parts[index]!);
    return result === null ? [] : Array.isArray(result) ? result : [result];
  });
  return drafts.length === 0 ? null : drafts.length === 1 ? drafts[0]! : drafts;
};

const isRace = (frame: SessionFrame): boolean => frame.ok("session.session-type") === "race";

const finalLapByCount: SessionTrigger = ({ frame }, state) => {
  const currentLap = freshValue<number>(frame, "timing.lap-number");
  const totalLaps = freshValue<number>(frame, "timing.total-laps");
  const current: { currentLap: number; totalLaps: number } | undefined =
    Number.isInteger(currentLap) && Number.isInteger(totalLaps) && (totalLaps as number) > 0
      ? { currentLap: currentLap as number, totalLaps: totalLaps as number }
      : undefined;
  if (!state.armed) {
    state.armed = true;
    state.previous = current;
    return null;
  }
  const previous = state.previous as typeof current;
  state.previous = current;
  if (!current || !previous || current.currentLap !== current.totalLaps || previous.currentLap >= current.totalLaps) return null;
  if (frame.simulator !== "f1-2025" && !isRace(frame)) return null;
  return {
    eventKey: "final-lap",
    severity: "info",
    payload: { lap: current.currentLap, totalLaps: current.totalLaps },
    evidenceSemanticIds: frame.simulator === "f1-2025" ? ["timing.lap-number", "timing.total-laps"] : ["timing.lap-number", "timing.total-laps", "session.session-type"],
  };
};

// F1 stamps race-start-at at lights out (LGOT after a start-lights sequence).
const f1LightsOut: SessionTrigger = ({ frame }, state) => {
  const startedAt = freshValue<number>(frame, "race.race-start-at");
  const started = typeof startedAt === "number" && Number.isFinite(startedAt);
  if (!state.armed) {
    state.armed = true;
    state.previous = started;
    return null;
  }
  const wasStarted = state.previous === true;
  state.previous = started;
  if (!started || wasStarted || !isRace(frame)) return null;
  return { eventKey: "green-flag", severity: "info", payload: { sessionPhase: "green" }, evidenceSemanticIds: ["race.race-start-at", "session.session-type"] };
};

const lapCompleted: SessionTrigger = ({ frame }, state) => {
  const current = freshValue<number>(frame, "timing.lap-number");
  if (!state.armed) {
    state.armed = true;
    state.previous = current;
    return null;
  }
  const previous = typeof state.previous === "number" ? state.previous : undefined;
  state.previous = current;
  if (typeof current !== "number" || !Number.isInteger(current) || previous === undefined || !Number.isInteger(previous) || current <= previous) return null;
  return { eventKey: "lap-completed", severity: "info", payload: { lap: current }, evidenceSemanticIds: ["timing.lap-number"] };
};

// LMU native game phases: 3 formation lap, 4 starting-light countdown, 5 green flag.
const LMU_FORMATION_PHASE = 3;
const LMU_GREEN_PHASE = 5;
const lmuStart: SessionTrigger = ({ frame }, state) => {
  const phase = freshValue<number>(frame, "session.game-phase");
  if (typeof phase !== "number" || !Number.isInteger(phase)) return null;
  if (!state.armed) {
    state.armed = true;
    state.previous = { phase, formationAnnounced: phase >= LMU_FORMATION_PHASE, greenAnnounced: phase >= LMU_GREEN_PHASE } satisfies StartState;
    return null;
  }
  const previous = state.previous as StartState;
  const eventKey = !isRace(frame)
    ? null
    : !previous.formationAnnounced && previous.phase < LMU_FORMATION_PHASE && phase === LMU_FORMATION_PHASE
      ? "pre-lights"
      : !previous.greenAnnounced && previous.phase < LMU_GREEN_PHASE && phase === LMU_GREEN_PHASE
        ? "green-flag"
        : null;
  previous.phase = phase;
  previous.formationAnnounced ||= phase >= LMU_FORMATION_PHASE;
  previous.greenAnnounced ||= phase >= LMU_GREEN_PHASE;
  if (eventKey === null) return null;
  return { eventKey, severity: "info", payload: { sessionPhase: eventKey === "pre-lights" ? "formation" : "green" }, evidenceSemanticIds: ["session.game-phase", "session.session-type"] };
};

const iracingStart: SessionTrigger = ({ frame }, state) => {
  const current = freshValue<number>(frame, "session.session-state");
  if (!state.armed) {
    state.armed = true;
    state.previous = current;
    return null;
  }
  const previous = state.previous;
  state.previous = current;
  if (current === undefined || !Number.isFinite(current) || Object.is(current, previous)) return null;
  const eventKey = previous === 2 && current === 3 ? "pre-lights" : current === 4 && previous !== undefined ? "green-flag" : null;
  if (eventKey === null) return null;
  return { eventKey, severity: "info", payload: { sessionPhase: eventKey === "pre-lights" ? "formation" : "green" }, evidenceSemanticIds: ["session.session-state"] };
};

// iRacing irsdk_Flags: white = 0x2 is shown to the driver starting the last lap.
const IRACING_WHITE_FLAG = 0x2;
const IRACING_CHECKERED_FLAG = 0x1;
const iracingFlag = (frame: SessionFrame, bit: number): boolean | undefined => {
  const flags = freshValue<number>(frame, "session.session-flags");
  return typeof flags === "number" && Number.isFinite(flags) ? (flags & bit) !== 0 : undefined;
};

const iracingFinalLap: SessionTrigger = ({ frame }, state): RaceEngineerTriggerResultV1 => {
  const white = iracingFlag(frame, IRACING_WHITE_FLAG);
  if (!state.armed) {
    state.armed = true;
    state.previous = white;
    return null;
  }
  const previous = state.previous;
  state.previous = white;
  if (white !== true || previous !== false || !isRace(frame)) return null;
  const lap = freshValue<number>(frame, "timing.lap-number");
  return {
    eventKey: "final-lap",
    severity: "info",
    payload: Number.isInteger(lap) ? { lap: lap as number } : {},
    evidenceSemanticIds: ["session.session-flags", "session.session-type"],
  };
};

const evoLapCounter: SessionTrigger = ({ frame }, state): RaceEngineerTriggerResultV1 => {
  const current: EvoLapState = {
    pit: frame.hasFresh("race.pit-status") ? frame.ok("race.pit-status") : undefined,
    lastLap: frame.hasFresh("timing.is-last-lap") ? frame.ok("timing.is-last-lap") === true : undefined,
  };
  if (!state.armed) {
    state.armed = true;
    state.previous = current;
    return null;
  }
  const previous = state.previous as EvoLapState;
  state.previous = current;
  if (!isRace(frame)) return null;
  // AC Evo has no session phase; a race start teleports the car from its garage box straight onto the grid.
  if (previous.pit === "in_pit" && current.pit === "out") {
    return { eventKey: "pre-lights", severity: "info", payload: { sessionPhase: "formation" }, evidenceSemanticIds: ["race.pit-status", "session.session-type"] };
  }
  if (previous.lastLap !== false || current.lastLap !== true) return null;
  const lap = frame.ok("timing.lap-number");
  const totalLaps = frame.ok("timing.total-laps");
  const counted = Number.isInteger(lap) && Number.isInteger(totalLaps) && (totalLaps as number) > 0;
  return {
    eventKey: "final-lap",
    severity: "info",
    payload: counted ? { lap: lap as number, totalLaps: totalLaps as number } : {},
    evidenceSemanticIds: counted ? ["timing.is-last-lap", "session.session-type", "timing.lap-number", "timing.total-laps"] : ["timing.is-last-lap", "session.session-type"],
  };
};

const accStart: SessionTrigger = ({ frame }, state) => {
  const current = sessionPhase(frame);
  if (current === undefined) {
    state.armed = false;
    state.previous = undefined;
    return null;
  }
  const runningPhase = 5;
  if (!state.armed) {
    state.armed = true;
    state.previous = { phase: current, formationAnnounced: current >= 3, greenAnnounced: current >= runningPhase } satisfies StartState;
    return null;
  }
  const previous = state.previous as StartState;
  const eventKey = !previous.formationAnnounced && previous.phase === 2 && current === 3
    ? "pre-lights"
    : !previous.greenAnnounced && previous.phase < runningPhase && current === runningPhase
      ? "green-flag"
      : null;
  previous.phase = current;
  previous.formationAnnounced ||= current >= 3;
  previous.greenAnnounced ||= current >= runningPhase;
  if (eventKey === null) return null;
  return { eventKey, severity: "info", payload: { sessionPhase: eventKey === "pre-lights" ? "formation" : "green" }, evidenceSemanticIds: ["session.session-state"] };
};

const LAP_COUNTERS: Partial<Record<SessionFrame["simulator"], SessionTrigger>> = {
  "f1-2025": combine([finalLapByCount, f1LightsOut]),
  "fm-2023": lapCompleted,
  ams2: lapCompleted,
  lmu: combine([lapCompleted, lmuStart]),
  iracing: combine([iracingStart, iracingFinalLap]),
  "ac-evo": evoLapCounter,
  acc: combine([accStart, finalLapByCount]),
};

const lapCounter: SessionTrigger = (input, state) => LAP_COUNTERS[input.frame.simulator]?.(input, state) ?? null;

const raceTime: RaceEngineerTriggerFunction<SessionTriggerState> = ({ frame }, state) => {
  const nativePhase = frame.hasFresh("session.session-state") ? frame.ok<number>("session.session-state") : undefined;
  const evo = frame.simulator === "ac-evo";
  const clockId = evo ? "timing.session-time-left-ms" : "timing.session-time-remain";
  const nativeRemaining = frame.hasFresh(clockId) ? frame.ok<number>(clockId) : undefined;
  const remainingSeconds = typeof nativeRemaining === "number" ? nativeRemaining / (evo ? 1000 : 1) : undefined;
  const raceOn = frame.hasFresh("race.is-race-on") ? frame.ok("race.is-race-on") : undefined;
  const active = (raceOn === true || raceOn === 1) && (frame.simulator === "acc"
    ? frame.hasFresh("session.session-type") && frame.ok("session.session-type") === "race" && (nativePhase === undefined || nativePhase === 5)
    : evo && frame.hasFresh("race.is-timed-race") && frame.ok("race.is-timed-race") === true);
  if (!active || remainingSeconds === undefined || !Number.isFinite(remainingSeconds) || remainingSeconds < 0) {
    state.armed = false;
    state.previous = undefined;
    return null;
  }
  const baseline = !state.armed;
  if (baseline) {
    state.armed = true;
    state.previous = { nextMilestone: 0 } satisfies RaceTimeState;
  }
  const previous = state.previous as RaceTimeState;
  let milestoneSeconds: number | undefined;
  while (previous.nextMilestone < TIME_MILESTONES_SECONDS.length && remainingSeconds <= TIME_MILESTONES_SECONDS[previous.nextMilestone]!) {
    milestoneSeconds = TIME_MILESTONES_SECONDS[previous.nextMilestone++];
  }
  // A joined-in-progress session never announces elapsed milestones. Sparse
  // samples announce only the latest crossing, not a burst of obsolete times.
  if (baseline || milestoneSeconds === undefined || remainingSeconds === 0) return null;
  return {
    eventKey: "race-time-remaining",
    severity: "info",
    payload: { remainingSeconds, milestoneSeconds, minutesRemaining: milestoneSeconds / 60 },
    evidenceSemanticIds: evo
      ? ["timing.session-time-left-ms", "race.is-timed-race", "race.is-race-on"]
      : nativePhase === undefined
        ? ["timing.session-time-remain", "race.is-race-on", "session.session-type"]
        : ["timing.session-time-remain", "race.is-race-on", "session.session-type", "session.session-state"],
  };
};

interface FlagFinishState {
  lap: number | undefined;
  lapChangedMs: number | undefined;
  finished: boolean;
}

const racePosition = (frame: SessionFrame): number | undefined => {
  const value = freshValue<number>(frame, "race.race-position");
  return Number.isInteger(value) && (value as number) >= 1 ? value as number : undefined;
};

const raceFinished = (position: number | undefined, evidence: TelemetryVariableId[]): RaceEngineerTriggerResultV1 => ({
  eventKey: "race-finished",
  severity: "info",
  payload: position === undefined ? {} : { position },
  evidenceSemanticIds: position === undefined ? evidence : [...evidence, "race.race-position"],
});

// The checkered flag waves for the whole field once the leader finishes; the player finishes at their next line crossing.
const checkeredFinish = (checkered: (frame: SessionFrame) => boolean | undefined, flagId: TelemetryVariableId): SessionTrigger => ({ frame, sessionTimeMs }, state) => {
  const flag = checkered(frame);
  const lapValue = freshValue<number>(frame, "timing.lap-number");
  const lap = Number.isInteger(lapValue) ? lapValue : undefined;
  if (!state.armed) {
    state.armed = true;
    state.previous = { lap, lapChangedMs: undefined, finished: false } satisfies FlagFinishState;
    return null;
  }
  const previous = state.previous as FlagFinishState;
  const crossed = lap !== undefined && previous.lap !== undefined && lap > previous.lap;
  previous.lap = lap;
  if (crossed) previous.lapChangedMs = sessionTimeMs;
  if (flag === false) previous.finished = false;
  if (previous.finished || flag !== true || !isRace(frame)) return null;
  const position = racePosition(frame);
  // The winner's own crossing raises the checkered flag, which can land a frame after the lap counter ticks.
  const winnerCrossing = !crossed && position === 1 && previous.lapChangedMs !== undefined && sessionTimeMs - previous.lapChangedMs <= WINNER_FLAG_LAG_MS;
  if (!crossed && !winnerCrossing) return null;
  previous.finished = true;
  return raceFinished(position, [flagId, "timing.lap-number", "session.session-type"]);
};

const flagStatusCheckered = (frame: SessionFrame): boolean | undefined => {
  const flag = freshValue<string>(frame, "race.flag-status");
  return flag === undefined ? undefined : flag === "checkered";
};

// Fires when the player's own classification flips to finished.
const statusFinish = (statusId: TelemetryVariableId, finishedCode: number): SessionTrigger => ({ frame }, state) => {
  const status = freshValue<number>(frame, statusId);
  const finished = typeof status === "number" ? status === finishedCode : undefined;
  if (!state.armed) {
    state.armed = true;
    state.previous = finished;
    return null;
  }
  const previous = state.previous;
  if (finished !== undefined) state.previous = finished;
  if (finished !== true || previous !== false || !isRace(frame)) return null;
  return raceFinished(racePosition(frame), [statusId, "session.session-type"]);
};

const accSessionEnded: SessionTrigger = ({ frame }, state) => {
  const current = sessionPhase(frame);
  if (current === undefined) {
    state.armed = false;
    state.previous = undefined;
    return null;
  }
  // ACC SessionOver/PostSession/ResultUI are terminal.
  const ended = current >= 6;
  if (!state.armed) {
    state.armed = true;
    state.previous = { phase: current, ended } satisfies SessionEndState;
    return null;
  }
  const previous = state.previous as SessionEndState;
  const announce = ended && !previous.ended && previous.phase >= 5;
  previous.phase = current;
  previous.ended ||= ended;
  if (!announce) return null;
  return {
    eventKey: "session-ended",
    severity: "info",
    payload: { sessionPhase: "finished" },
    evidenceSemanticIds: ["session.session-state"],
  };
};

// F1 result status 3 and LMU/AMS2 finish status 1 mean the car has taken the flag.
const F1_RESULT_FINISHED = 3;
const FINISH_STATUS_FINISHED = 1;
const SESSION_END_MESSAGES: Partial<Record<SessionFrame["simulator"], SessionTrigger>> = {
  "ac-evo": checkeredFinish(flagStatusCheckered, "race.flag-status"),
  acc: combine([checkeredFinish(flagStatusCheckered, "race.flag-status"), accSessionEnded]),
  iracing: checkeredFinish((frame) => iracingFlag(frame, IRACING_CHECKERED_FLAG), "session.session-flags"),
  "f1-2025": statusFinish("race.result-status", F1_RESULT_FINISHED),
  lmu: statusFinish("race.finish-status", FINISH_STATUS_FINISHED),
  ams2: statusFinish("race.finish-status", FINISH_STATUS_FINISHED),
};

const sessionEndMessages: SessionTrigger = (input, state) => SESSION_END_MESSAGES[input.frame.simulator]?.(input, state) ?? null;

export const triggerPosition = position;
export const triggerLapCounter = lapCounter;
export const triggerRaceTime = raceTime;
export const triggerSessionEndMessages = sessionEndMessages;
export { createPreviousValueState } from "../common";
