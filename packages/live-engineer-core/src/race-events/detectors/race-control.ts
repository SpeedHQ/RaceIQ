import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { enumCode } from "../common";
import { IRSDK_FLAGS } from "../status";
import { defineHandler, type Emit, type HandlerContext, type HandlerFrame, type Payload } from "../types";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

const ACC_PENALTY_CODE_MAX = 22;

interface PenaltyCodeState { armed: boolean; previous?: number }
interface PenaltyCountState { armed: boolean; previous?: unknown }

export const penaltyIssuedFromCode = defineHandler({
  event: "penalty-issued", method: "penalty code change",
  requires: ["race.penalty-code"], readiness: [], optional: [],
  emits: ["penalty-issued"],
  createState: (): PenaltyCodeState => ({ armed: false }),
  run({ frame }, state, emit) {
    const code = enumCode(frame.ok("race.penalty-code"));
    if (code === undefined || code < 0 || code > ACC_PENALTY_CODE_MAX) {
      state.armed = false;
      state.previous = undefined;
      return;
    }
    const previous = state.previous;
    state.previous = code;
    if (!state.armed) { state.armed = true; return; }
    if (code === 0 || code === previous) return;
    emit("penalty-issued", { previousCode: previous as number, code }, ["race.penalty-code"]);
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
    emit("penalty-issued", { previous, count: current }, ["race.penalties"]);
  },
});

const TRACK_CUT_SETTLE_MS = 200;

interface TrackCutState { lap?: unknown; clean: boolean; invalidSinceMs?: number }

const restartTrackCutLap = (state: TrackCutState, lap: unknown, valid: unknown, context: { pit: boolean; formation: boolean }): void => {
  state.lap = lap;
  state.clean = valid === true && !context.pit && !context.formation;
  state.invalidSinceMs = undefined;
};

export const trackCutOnInvalidLap = defineHandler({
  event: "track-cut", method: "current lap turns invalid on track, once per lap",
  requires: ["timing.current-lap-valid", "timing.lap-number"], readiness: ["race.pit-status"], optional: [],
  emits: ["track-cut"],
  createState: (): TrackCutState => ({ clean: false }),
  run({ frame, context, sessionTimeMs }, state, emit) {
    const valid = frame.ok("timing.current-lap-valid");
    const lap = frame.ok("timing.lap-number");
    if (lap !== state.lap || valid !== false || context.pit || context.formation) {
      restartTrackCutLap(state, lap, valid, context);
      return;
    }
    if (!state.clean || !finite(lap)) return;
    state.invalidSinceMs ??= sessionTimeMs;
    if (sessionTimeMs - state.invalidSinceMs < TRACK_CUT_SETTLE_MS) return;
    state.clean = false;
    emit("track-cut", { lap }, ["timing.current-lap-valid", "timing.lap-number"]);
  },
});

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
  observed?: unknown;
  observedSectorKey?: string;
  observedSectors?: readonly number[];
  lost?: boolean;
}
interface FlagReading { flag: unknown; evidence: TelemetryVariableId[]; sector?: number; sectors?: readonly number[] }
type FlagEmit = Emit<"flag-change", "flag-change">;

const createFlagState = (): FlagState => ({ armed: false });

// LMU writes 1 for an active local yellow and 11 (plus 0 in older captures) when clear.
const LMU_LOCAL_YELLOW = 1;

const lmuActiveSectors = (sectors: unknown): readonly number[] => {
  if (!Array.isArray(sectors)) return [];
  const active: number[] = [];
  for (const [index, value] of sectors.entries()) {
    if (enumCode(value) === LMU_LOCAL_YELLOW) active.push(index + 1);
  }
  return active;
};

const lmuReading = (frame: FlagFrame): FlagReading => {
  const active = lmuActiveSectors(frame.ok("race.sector-flags"));
  const sectorFields = active.length === 0 ? {} : active.length === 1 ? { sector: active[0]! } : { sectors: active };
  const state = enumCode(frame.ok("race.yellow-flag-state"));
  if (state === LMU_RACE_HALT_STATE) return { flag: "red", evidence: ["race.yellow-flag-state"] };
  if (state !== undefined && Object.hasOwn(LMU_YELLOW_STATES, state)) {
    return { flag: "yellow", evidence: ["race.yellow-flag-state"], ...sectorFields };
  }
  if (active.length > 0) return { flag: "yellow", evidence: ["race.sector-flags"], ...sectorFields };
  const primary = enumCode(frame.ok("race.primary-flag"));
  if (primary === LMU_PRIMARY_BLUE) return { flag: "blue", evidence: ["race.primary-flag"] };
  if (primary === LMU_PRIMARY_GREEN) return { flag: "green", evidence: ["race.primary-flag"] };
  return { flag: undefined, evidence: ["race.primary-flag"] };
};

const statusReading = (frame: FlagFrame): FlagReading => {
  const status = frame.ok("race.flag-status");
  if (status !== undefined) return { flag: status, evidence: ["race.flag-status"] };
  const sessionFlags = frame.ok("session.session-flags");
  return {
    flag: finite(sessionFlags) ? (sessionFlags & IRSDK_FLAGS.repair ? "repair" : "none") : undefined,
    evidence: ["session.session-flags"],
  };
};

// When several bits are set, the first matching entry wins: stop orders, then personal orders, then track state.
const IRACING_FLAG_PRIORITY: readonly (readonly [flag: string, mask: number])[] = [
  ["red", IRSDK_FLAGS.red],
  ["black", IRSDK_FLAGS.black | IRSDK_FLAGS.disqualify],
  ["repair", IRSDK_FLAGS.repair],
  ["yellow", IRSDK_FLAGS.yellow | IRSDK_FLAGS.yellowWaving | IRSDK_FLAGS.caution | IRSDK_FLAGS.cautionWaving],
  ["blue", IRSDK_FLAGS.blue],
  ["checkered", IRSDK_FLAGS.checkered],
  ["white", IRSDK_FLAGS.white],
];

const iracingReading = (frame: HandlerFrame<"session.session-flags" | "session.session-type", never>): FlagReading => {
  const bits = frame.ok("session.session-flags");
  const evidence: TelemetryVariableId[] = ["session.session-flags"];
  if (!finite(bits)) return { flag: undefined, evidence };
  // In a race, white and checkered are already announced by the final-lap and race-finished callouts.
  const race = frame.ok("session.session-type") === "race";
  const match = IRACING_FLAG_PRIORITY.find(([flag, mask]) => (bits & mask) !== 0 && !(race && (flag === "white" || flag === "checkered")));
  return { flag: match?.[0] ?? "none", evidence };
};

const flagActiveSectors = (sector: number | undefined, sectors: readonly number[] | undefined): readonly number[] =>
  sectors ?? (sector === undefined ? [] : [sector]);

const clearedYellowSectors = (
  current: unknown, previous: unknown, previousSectors: readonly number[], activeSectors: readonly number[],
): readonly number[] =>
  current === "yellow" && previous === "yellow" ? previousSectors.filter((value) => !activeSectors.includes(value)) : [];

const flagChangePayload = (
  previous: unknown, current: unknown, sector: number | undefined, sectors: readonly number[] | undefined, clearedSectors: readonly number[],
): Payload<"flag-change", "flag-change"> => ({
  previous: String(previous), current: String(current),
  ...(sector === undefined ? {} : { sector }),
  ...(sectors === undefined ? {} : { sectors }),
  ...(clearedSectors.length === 1 ? { clearedSector: clearedSectors[0]! } : clearedSectors.length > 1 ? { clearedSectors } : {}),
});

const emitLostFlag = (state: FlagState, emit: FlagEmit, evidence: readonly TelemetryVariableId[]): void => {
  if (state.observed === undefined || state.lost) return;
  state.lost = true;
  state.observedSectorKey = undefined;
  state.observedSectors = undefined;
  emit("flag-change", { previous: String(state.observed), current: null }, evidence);
};

function stepFlagChange(input: FlagStepInput, state: FlagState, emit: FlagEmit, read: (frame: FlagFrame) => FlagReading): void {
  const { flag: current, evidence, sector, sectors } = read(input.frame);
  const activeSectors = flagActiveSectors(sector, sectors);
  const sectorKey = activeSectors.join(",");
  if (!state.armed) { state.armed = true; state.observed = current; state.observedSectorKey = sectorKey; state.observedSectors = activeSectors; return; }
  if (current === undefined) { emitLostFlag(state, emit, evidence); return; }
  if (Object.is(current, state.observed) && state.observedSectorKey === sectorKey && !state.lost) return;
  const previous = state.observed;
  const clearedSectors = clearedYellowSectors(current, previous, state.observedSectors ?? [], activeSectors);
  state.observed = current;
  state.observedSectorKey = sectorKey;
  state.observedSectors = activeSectors;
  state.lost = false;
  emit("flag-change", flagChangePayload(previous, current, sector, sectors, clearedSectors), evidence);
}

export const flagChangeFromFlagStatus = defineHandler({
  event: "flag-change", method: "flag status changes",
  requires: ["race.flag-status"], readiness: ["race.pit-status"], optional: ["session.session-flags"],
  emits: ["flag-change"],
  createState: createFlagState,
  run: (input, state, emit) => stepFlagChange(input, state, emit, statusReading),
});

export const flagChangeFromFlagStatusInSession = defineHandler({
  event: "flag-change", method: "flag status changes in session",
  requires: ["race.flag-status"], readiness: ["race.pit-status", "session.session-state"], optional: ["session.session-flags"],
  emits: ["flag-change"],
  createState: createFlagState,
  run: (input, state, emit) => stepFlagChange(input, state, emit, statusReading),
});

export const flagChangeFromSessionFlags = defineHandler({
  event: "flag-change", method: "session flags change",
  requires: ["session.session-flags"], readiness: [], optional: ["session.session-type"],
  emits: ["flag-change"],
  createState: createFlagState,
  run: (input, state, emit) => stepFlagChange(input, state, emit, () => iracingReading(input.frame)),
});

export const flagChangeFromLmuState = defineHandler({
  event: "flag-change", method: "lmu flag state changes",
  requires: ["race.primary-flag", "race.yellow-flag-state"], readiness: [], optional: ["race.sector-flags"],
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
    emit(active ? "drs-open" : "drs-closed", { active }, ["aero.drs-active"]);
  },
});
