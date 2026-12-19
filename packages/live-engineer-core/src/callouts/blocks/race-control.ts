import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { defineHandler, type Emit, type HandlerContext, type HandlerFrame } from "../types";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const ACC_PENALTY_CODE_MAX = 21;

interface PenaltyCodeState { armed: boolean; previous?: number }
interface PenaltyCountState { armed: boolean; previous?: unknown }

export const penaltyIssuedFromCode = defineHandler({
  event: "penalty-issued", method: "penalty code change",
  requires: ["race.penalty-code"], readiness: [], optional: [],
  emits: ["penalty-issued"],
  createState: (): PenaltyCodeState => ({ armed: false }),
  run({ frame }, state, emit) {
    const code = frame.ok("race.penalty-code");
    if (!finite(code) || !Number.isInteger(code) || code < 0 || code > ACC_PENALTY_CODE_MAX) {
      state.armed = false;
      state.previous = undefined;
      return;
    }
    const previous = state.previous;
    state.previous = code;
    if (!state.armed) { state.armed = true; return; }
    if (code === 0 || code === previous) return;
    emit("penalty-issued", { previousCode: previous as number, code }, "warning", ["race.penalty-code"]);
  },
});

export const penaltyIssuedFromCount = defineHandler({
  event: "penalty-issued", method: "penalty count increase",
  requires: ["race.penalties"], readiness: [], optional: [],
  emits: ["penalty-issued"],
  createState: (): PenaltyCountState => ({ armed: false }),
  run({ frame }, state, emit) {
    const current = frame.ok("race.penalties");
    if (!state.armed) { state.armed = true; state.previous = current; return; }
    const previous = state.previous;
    state.previous = current;
    if (!finite(current) || !finite(previous) || current <= previous) return;
    emit("penalty-issued", { previous, count: current }, "warning", ["race.penalties"]);
  },
});

const IRACING_REPAIR_FLAG = 0x00100000;
const MECHANICAL_FLAGS: Record<string, true> = { orange: true, orange_circle: true, repair: true };
const URGENT_FLAGS: Record<string, true> = { red: true, black: true };
const FLAG_SETTLE_MS = 500;
const LMU_YELLOW_STATES: Record<number, true> = { 1: true, 2: true, 3: true, 4: true, 5: true };
const LMU_RACE_HALT_STATE = 7;
const LMU_PRIMARY_BLUE = 6;
const LMU_PRIMARY_GREEN = 0;

type FlagFrame = HandlerFrame<
  "race.flag-status" | "session.session-flags" | "timing.lap-number"
  | "race.yellow-flag-state" | "race.sector-flags" | "race.primary-flag",
  never
>;
interface FlagStepInput {
  frame: FlagFrame;
  context: { pit: boolean; formation: boolean };
  sessionTimeMs: number;
}
interface FlagState {
  armed: boolean;
  previous?: unknown;
  candidate?: unknown;
  changedAt?: number;
  reminderAfterLap?: number;
}
interface FlagReading { flag: unknown; evidence: TelemetryVariableId[] }
type FlagEmit = Emit<"flag-change", "flag-change">;

const createFlagState = (): FlagState => ({ armed: false });

const lmuReading = (frame: FlagFrame): FlagReading => {
  const state = frame.ok("race.yellow-flag-state");
  if (state === LMU_RACE_HALT_STATE) return { flag: "red", evidence: ["race.yellow-flag-state"] };
  if (finite(state) && Object.hasOwn(LMU_YELLOW_STATES, state)) return { flag: "yellow", evidence: ["race.yellow-flag-state"] };
  const sectors = frame.ok("race.sector-flags");
  if (Array.isArray(sectors) && sectors.some((value) => finite(value) && value > 0)) return { flag: "yellow", evidence: ["race.sector-flags"] };
  const primary = frame.ok("race.primary-flag");
  if (primary === LMU_PRIMARY_BLUE) return { flag: "blue", evidence: ["race.primary-flag"] };
  if (primary === LMU_PRIMARY_GREEN) return { flag: "green", evidence: ["race.primary-flag"] };
  return { flag: undefined, evidence: ["race.primary-flag"] };
};

const statusReading = (frame: FlagFrame): FlagReading => {
  const status = frame.ok("race.flag-status");
  if (status !== undefined) return { flag: status, evidence: ["race.flag-status"] };
  const sessionFlags = frame.ok("session.session-flags");
  return {
    flag: finite(sessionFlags) ? (sessionFlags & IRACING_REPAIR_FLAG ? "repair" : "none") : undefined,
    evidence: ["session.session-flags"],
  };
};

const isFlagIn = (table: Record<string, true>, flag: unknown): boolean => typeof flag === "string" && Object.hasOwn(table, flag);
const flagChangeBlocked = (input: FlagStepInput): boolean => Boolean(input.context.pit || input.context.formation);

function emitFlagReminder(input: FlagStepInput, state: FlagState, current: unknown, lap: unknown, evidence: TelemetryVariableId[], emit: FlagEmit): void {
  if (!isFlagIn(MECHANICAL_FLAGS, current) || state.reminderAfterLap === undefined || !finite(lap) || lap <= state.reminderAfterLap || flagChangeBlocked(input)) return;
  state.reminderAfterLap = undefined;
  emit("flag-change", { previous: String(current), current: String(current), reminder: true }, "warning", [...evidence, "timing.lap-number"]);
}

const flagStillSettling = (input: FlagStepInput, state: FlagState, current: unknown): boolean =>
  state.changedAt === undefined || (input.sessionTimeMs - state.changedAt < FLAG_SETTLE_MS && !isFlagIn(URGENT_FLAGS, current));

function stepFlagChange(input: FlagStepInput, state: FlagState, emit: FlagEmit, read: (frame: FlagFrame) => FlagReading): void {
  const { flag: current, evidence } = read(input.frame);
  if (!state.armed) { state.armed = true; state.previous = current; return; }
  if (current === undefined) { state.candidate = undefined; state.changedAt = undefined; return; }
  const lap = input.frame.ok("timing.lap-number");
  if (Object.is(current, state.previous)) {
    state.candidate = undefined; state.changedAt = undefined;
    emitFlagReminder(input, state, current, lap, evidence, emit);
    return;
  }
  if (!Object.is(current, state.candidate)) { state.candidate = current; state.changedAt = input.sessionTimeMs; }
  if (flagStillSettling(input, state, current) || flagChangeBlocked(input)) return;
  const previous = state.previous;
  state.previous = current; state.candidate = undefined; state.changedAt = undefined;
  state.reminderAfterLap = isFlagIn(MECHANICAL_FLAGS, current) && finite(lap) ? lap : undefined;
  emit("flag-change", { previous: String(previous), current: String(current) }, "warning", evidence);
}

export const flagChangeFromFlagStatus = defineHandler({
  event: "flag-change", method: "flag status settle",
  requires: ["race.flag-status"], readiness: ["race.pit-status"], optional: ["session.session-flags", "timing.lap-number"],
  emits: ["flag-change"],
  createState: createFlagState,
  run: (input, state, emit) => stepFlagChange(input, state, emit, statusReading),
});

export const flagChangeFromFlagStatusInSession = defineHandler({
  event: "flag-change", method: "flag status settle in session",
  requires: ["race.flag-status"], readiness: ["race.pit-status", "session.session-state"], optional: ["session.session-flags", "timing.lap-number"],
  emits: ["flag-change"],
  createState: createFlagState,
  run: (input, state, emit) => stepFlagChange(input, state, emit, statusReading),
});

export const flagChangeFromSessionFlags = defineHandler({
  event: "flag-change", method: "session flags settle",
  requires: ["session.session-flags"], readiness: [], optional: ["race.flag-status", "timing.lap-number"],
  emits: ["flag-change"],
  createState: createFlagState,
  run: (input, state, emit) => stepFlagChange(input, state, emit, statusReading),
});

export const flagChangeFromLmuState = defineHandler({
  event: "flag-change", method: "lmu flag state settle",
  requires: ["race.primary-flag", "race.yellow-flag-state"], readiness: [], optional: ["race.sector-flags", "timing.lap-number"],
  emits: ["flag-change"],
  createState: createFlagState,
  run: (input, state, emit) => stepFlagChange(input, state, emit, lmuReading),
});

interface DrsState { armed: boolean; previous?: unknown }

const drsGateClosed = (running: boolean, sessionType: unknown, context: HandlerContext<"drs">): boolean =>
  !running || sessionType !== "race" || context.pit || context.formation || context.caution || context.spectating;

export const drsFromActiveFlag = defineHandler({
  event: "drs", method: "drs active transition",
  requires: ["aero.drs-active", "race.is-race-on", "session.session-type"],
  readiness: ["race.pit-status", "race.flag-status"],
  optional: [],
  emits: ["drs-open", "drs-closed"],
  createState: (): DrsState => ({ armed: false }),
  run({ frame, context }, state, emit) {
    const running = frame.ok("race.is-race-on") === true;
    if (drsGateClosed(running, frame.ok("session.session-type"), context)) {
      state.armed = false;
      state.previous = undefined;
      return;
    }
    const active = frame.ok("aero.drs-active");
    const previous = state.previous;
    state.previous = active;
    if (typeof active !== "boolean") { state.armed = false; return; }
    if (!state.armed) { state.armed = true; return; }
    if (active === previous) return;
    emit(active ? "drs-open" : "drs-closed", { active }, "info", ["aero.drs-active"]);
  },
});
