import type { FlagSectorScope } from "@raceiq/shared/racing/flag-sector-scope";
import type { ScreenPenalty } from "@raceiq/shared/telemetry/live/screen-standings";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import { enumCode } from "../common";
import type { RaceEventContextV1, ScreenPenaltyReading } from "../contracts";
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

interface CalledPenalty { carKey: string | null; position: number; penalty: ScreenPenalty }
/** `player` is undefined until the first reading: a penalty that is already there when reading starts is not news. */
interface StandingsPenaltyState { player: ScreenPenalty | null | undefined; cars: CalledPenalty[]; playerPosition?: number }

/** A distance counts down while it is served, so only its appearance is news. */
const isNewPenalty = (called: ScreenPenalty | null, shown: ScreenPenalty): boolean =>
  called?.kind !== shown.kind || (called.kind === "time" && shown.kind === "time" && shown.seconds > called.seconds);

/** The screen shows the total of all time penalties. */
const addedPenalty = (called: ScreenPenalty | null, shown: ScreenPenalty): ScreenPenalty =>
  called?.kind === "time" && shown.kind === "time" ? { ...shown, seconds: Math.round((shown.seconds - called.seconds) * 1000) / 1000 } : shown;

/** Overtaking swaps places with the player, so a car without a known name or number is followed by its place. */
const followOvertake = (state: StandingsPenaltyState, position: unknown): void => {
  if (!finite(position)) return;
  const previous = state.playerPosition;
  state.playerPosition = position;
  if (previous === undefined || Math.abs(position - previous) !== 1) return;
  for (const car of state.cars) if (car.position === position) car.position = previous;
};

const CAR_NUMBER = /^\d+$/;
/** A name can be read differently later. A car number is only used once confirmed, so another number is another car. */
const isRespelled = (called: CalledPenalty, { carKey, position, penalty }: ScreenPenaltyReading): boolean =>
  called.position === position && !CAR_NUMBER.test(carKey ?? "") && penalty !== null && !isNewPenalty(called.penalty, penalty) && !isNewPenalty(penalty, called.penalty);

const calledCar = (cars: readonly CalledPenalty[], reading: ScreenPenaltyReading): CalledPenalty | undefined => {
  const { carKey, position } = reading;
  return cars.find((car) => carKey !== null && car.carKey === carKey) ??
    cars.find((car) => car.position === position && (carKey === null || car.carKey === null)) ??
    cars.find((car) => isRespelled(car, reading));
};

/** Remembers what is shown and returns what the driver has not heard yet: what was added for them, the total for another car. */
const rememberPenalty = (state: StandingsPenaltyState, reading: ScreenPenaltyReading): ScreenPenalty | null => {
  const { role, carKey, position, penalty } = reading;
  if (role === "player") {
    const called = state.player;
    state.player = penalty;
    return called !== undefined && penalty !== null && isNewPenalty(called, penalty) ? addedPenalty(called, penalty) : null;
  }
  const called = calledCar(state.cars, reading);
  if (penalty === null) {
    state.cars = state.cars.filter((car) => car !== called);
    return null;
  }
  if (!called) {
    state.cars.push({ carKey, position, penalty });
    return penalty;
  }
  const isNew = isNewPenalty(called.penalty, penalty);
  Object.assign(called, { carKey: carKey ?? called.carKey, position, penalty });
  return isNew ? penalty : null;
};

export const standingsPenaltyFromScreen = defineHandler({
  event: "standings-penalty", method: "new penalty on the in-game standings read from the screen",
  requires: ["race.race-position"], readiness: [], optional: [], source: "screen-standings",
  emits: ["standings-penalty"],
  createState: (): StandingsPenaltyState => ({ player: undefined, cars: [] }),
  run({ frame, context }, state, emit) {
    followOvertake(state, frame.ok("race.race-position"));
    for (const reading of context.screenPenalties ?? []) {
      const penalty = rememberPenalty(state, reading);
      if (penalty === null) continue;
      emit("standings-penalty", { role: reading.role, kind: penalty.kind, seconds: penalty.kind === "time" ? penalty.seconds : null }, ["race.race-position"]);
    }
  },
});

const INCIDENT_WARNING_POINTS = [4, 2] as const;

type IncidentCountId = "race.team-incident-count" | "race.player-incident-count";
interface IncidentLimitState { countId?: IncidentCountId; count: number; limit: number; crossed: number }

const incidentLimitValue = (value: unknown): number | undefined => {
  const limit = enumCode(typeof value === "string" ? value.trim() : value);
  return limit !== undefined && limit > 0 ? limit : undefined;
};

const crossedWarnings = (remaining: number): number => INCIDENT_WARNING_POINTS.filter((points) => remaining <= points).length;

const incidentWarningDue = (state: IncidentLimitState, countId: IncidentCountId, count: number, limit: number, crossed: number): boolean => {
  const comparable = state.countId === countId && state.limit === limit;
  return comparable && count > state.count && crossed > state.crossed && count < limit;
};

export const incidentLimitFromCount = defineHandler({
  event: "incident-limit", method: "incident count nears the session limit",
  requires: ["session.configuration.incident-limit", "race.player-incident-count"], readiness: [], optional: ["race.team-incident-count"],
  emits: ["incident-limit-near"],
  createState: (): IncidentLimitState => ({ count: 0, limit: 0, crossed: 0 }),
  run({ frame }, state, emit) {
    const limit = incidentLimitValue(frame.ok("session.configuration.incident-limit"));
    const team = frame.ok("race.team-incident-count");
    const countId: IncidentCountId = finite(team) ? "race.team-incident-count" : "race.player-incident-count";
    const count = finite(team) ? team : frame.ok("race.player-incident-count");
    if (limit === undefined || !finite(count) || count < 0) return;
    const remaining = limit - count;
    const crossed = crossedWarnings(remaining);
    const due = incidentWarningDue(state, countId, count, limit, crossed);
    Object.assign(state, { countId, count, limit, crossed });
    if (due) emit("incident-limit-near", { count, limit, remaining }, ["session.configuration.incident-limit", countId]);
  },
});

const PACE_LINEUP_STABLE_MS = 2_000;
const IRACING_PARADE_LAPS = 3;
const PACE_CAUTION_MASK = IRSDK_FLAGS.caution | IRSDK_FLAGS.cautionWaving | IRSDK_FLAGS.oneLapToGreen;

interface PaceLineupState { row?: number; sinceMs: number; calledRow?: number }

const paceSlot = (values: unknown, carIndex: unknown): number | undefined => {
  const slot = Array.isArray(values) && finite(carIndex) ? values[carIndex] : undefined;
  return finite(slot) && slot >= 0 ? slot : undefined;
};

const behindPaceCar = (frame: HandlerFrame<"session.session-type" | "session.session-state", "session.session-flags">): boolean => {
  const flags = frame.ok("session.session-flags");
  const caution = finite(flags) && (flags & PACE_CAUTION_MASK) !== 0;
  return frame.ok("session.session-type") === "race" && (frame.ok("session.session-state") === IRACING_PARADE_LAPS || caution);
};

export const paceLineupFromPaceRow = defineHandler({
  event: "pace-lineup", method: "assigned pace row holds for two seconds",
  requires: ["race.competitor.pace-row", "race.competitor.pace-line", "identity.player-car-index", "session.session-state", "session.session-type"],
  readiness: [], optional: ["session.session-flags"],
  emits: ["pace-lineup"],
  createState: (): PaceLineupState => ({ sinceMs: 0 }),
  run({ frame, context, sessionTimeMs }, state, emit) {
    if (!behindPaceCar(frame)) {
      state.row = undefined;
      state.calledRow = undefined;
      return;
    }
    const carIndex = frame.ok("identity.player-car-index");
    const row = paceSlot(frame.ok("race.competitor.pace-row"), carIndex);
    const line = paceSlot(frame.ok("race.competitor.pace-line"), carIndex);
    if (row === undefined || line === undefined || context.pit) {
      state.row = undefined;
      return;
    }
    if (row !== state.row || sessionTimeMs < state.sinceMs) {
      state.row = row;
      state.sinceMs = sessionTimeMs;
      return;
    }
    if (row === state.calledRow || sessionTimeMs - state.sinceMs < PACE_LINEUP_STABLE_MS) return;
    state.calledRow = row;
    // The pace line only says "pole side" or "other side", and iRacing's session info is unreliable about which side pole is on.
    emit("pace-lineup", { row: row + 1, lane: "single" }, ["race.competitor.pace-row", "race.competitor.pace-line", "identity.player-car-index"]);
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

/** About half a car's width plus the error of the track data, so that a wide line over a kerb is not a cut. */
const TRACK_EDGE_MARGIN_M = 1.5;
/** The edges have single wrong points. */
const TRACK_EDGE_SETTLE_MS = 300;

/** A recorded Forza pit visit kept the car outside the edges for 36 seconds; real cuts took up to 9. */
const PIT_VISIT_MIN_MS = 10_000;

interface TrackEdgeState {
  lap?: unknown;
  reported: boolean;
  wasOnTrack: boolean;
  outsideSinceMs?: number;
  /** A cut on a track without a known pit lane, which may still turn out to be a pit visit. */
  held?: { lap: number; sinceMs: number };
}
type TrackEdgeContext = Pick<RaceEventContextV1, "outsideTrackM" | "pitLane" | "pit" | "formation">;

const isOutsideTrack = ({ outsideTrackM = 0, pit, formation }: TrackEdgeContext): boolean =>
  outsideTrackM > TRACK_EDGE_MARGIN_M && !pit && !formation;

/** Returns the lap of a held cut once the car is back soon enough for it not to be a pit visit. */
const returnToTrack = (state: TrackEdgeState, sessionTimeMs: number): number | null => {
  const { held } = state;
  state.held = undefined;
  state.wasOnTrack = true;
  if (!held || sessionTimeMs - held.sinceMs >= PIT_VISIT_MIN_MS) return null;
  if (held.lap === state.lap) state.reported = true;
  return held.lap;
};

/** Returns the lap of a cut that cannot be the way into the pits. */
const stayOutside = (state: TrackEdgeState, pitLane: TrackEdgeContext["pitLane"], sessionTimeMs: number): number | null => {
  state.outsideSinceMs ??= sessionTimeMs;
  if (pitLane === "near") state.wasOnTrack = false;
  const isSettled = sessionTimeMs - state.outsideSinceMs >= TRACK_EDGE_SETTLE_MS;
  if (!isSettled || !state.wasOnTrack || state.reported || !finite(state.lap)) return null;
  if (pitLane === undefined) {
    state.held ??= { lap: state.lap, sinceMs: state.outsideSinceMs };
    return null;
  }
  state.reported = true;
  state.wasOnTrack = false;
  return state.lap;
};

export const trackCutFromTrackEdges = defineHandler({
  event: "track-cut", method: "car centre stays outside the mapped track edges, once per lap",
  requires: ["motion.position-x", "motion.position-z", "timing.lap-number"], readiness: [], optional: [], gate: "any",
  emits: ["track-cut"],
  createState: (): TrackEdgeState => ({ reported: false, wasOnTrack: false }),
  run({ frame, context, sessionTimeMs }, state, emit) {
    const lap = frame.ok("timing.lap-number");
    const hasPosition = finite(frame.ok("motion.position-x")) && finite(frame.ok("motion.position-z"));
    if (lap !== state.lap) Object.assign(state, { lap, reported: false });
    if (context.pit || context.formation) state.held = undefined;
    let cutLap: number | null = null;
    if (hasPosition && isOutsideTrack(context)) cutLap = stayOutside(state, context.pitLane, sessionTimeMs);
    else {
      state.outsideSinceMs = undefined;
      if (context.outsideTrackM === 0) cutLap = returnToTrack(state, sessionTimeMs);
    }
    if (cutLap !== null) emit("track-cut", { lap: cutLap }, ["motion.position-x", "motion.position-z", "timing.lap-number"]);
  },
});

interface LmuTrackCutState { lap?: unknown; steps?: unknown; valid?: unknown; reported: boolean }

export const trackCutFromLmuLimits = defineHandler({
  event: "track-cut", method: "track-limits steps rise or the current lap turns invalid, once per lap",
  requires: ["identity.track-limits-steps", "timing.lap-number"], readiness: [], optional: ["timing.current-lap-valid"],
  emits: ["track-cut"],
  createState: (): LmuTrackCutState => ({ reported: false }),
  run({ frame, context }, state, emit) {
    const lap = frame.ok("timing.lap-number");
    const steps = frame.ok("identity.track-limits-steps");
    const valid = frame.ok("timing.current-lap-valid");
    const stepped = finite(steps) && finite(state.steps) && steps > state.steps;
    const invalidated = state.valid === true && valid === false;
    state.steps = steps;
    state.valid = valid;
    if (lap !== state.lap) {
      state.lap = lap;
      state.reported = false;
    }
    if (!(stepped || invalidated) || state.reported || context.pit || context.formation || !finite(lap)) return;
    state.reported = true;
    emit("track-cut", { lap }, [stepped ? "identity.track-limits-steps" : "timing.current-lap-valid", "timing.lap-number"]);
  },
});

const LMU_YELLOW_STATES: Record<number, true> = { 1: true, 2: true, 3: true, 4: true, 5: true };
const LMU_RACE_HALT_STATE = 7;
const LMU_PRIMARY_BLUE = 6;
const LMU_PRIMARY_GREEN = 0;

type FlagFrame = HandlerFrame<
  "race.flag-status" | "session.session-flags" | "timing.lap-number"
  | "race.yellow-flag-state" | "race.sector-flags" | "race.primary-flag" | "timing.sector.current-index",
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
  /** Yellows are out, but none the driver asked to hear about. */
  scopedOut?: boolean;
  /** The last reading was a red flag or full-course yellow. */
  raceWide?: boolean;
  /** Yellows named only because a race-wide flag ended with none in scope. */
  carriedSectors?: readonly number[];
}
interface FlagReading {
  flag: unknown;
  evidence: TelemetryVariableId[];
  sector?: number;
  sectors?: readonly number[];
  scopedOut?: true;
  /** Yellow, or named until this frame, but outside what the driver chose to hear about. */
  outOfScopeSectors?: readonly number[];
  raceWide?: true;
  carriedSectors?: readonly number[];
}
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

const LMU_SECTOR_COUNT = 3;

const lmuSectorFields = (sectors: readonly number[]): Pick<FlagReading, "sector" | "sectors"> =>
  sectors.length === 0 ? {} : sectors.length === 1 ? { sector: sectors[0]! } : { sectors };

/** One-based sectors in scope for the player, or undefined when every sector is. */
const lmuSectorsInScope = (frame: FlagFrame, scope: FlagSectorScope): readonly number[] | undefined => {
  if (scope === "all") return undefined;
  const index = frame.ok("timing.sector.current-index");
  if (!finite(index) || !Number.isInteger(index) || index < 0 || index >= LMU_SECTOR_COUNT) return undefined;
  return scope === "current" ? [index + 1] : [index + 1, ((index + 1) % LMU_SECTOR_COUNT) + 1];
};

const without = (sectors: readonly number[], excluded: readonly number[]): readonly number[] => sectors.filter((sector) => !excluded.includes(sector));

const outOfScopeField = (sectors: readonly number[]): Pick<FlagReading, "outOfScopeSectors"> => sectors.length === 0 ? {} : { outOfScopeSectors: sectors };

const lmuReading = (frame: FlagFrame, scope: FlagSectorScope, last: FlagState): FlagReading => {
  const active = lmuActiveSectors(frame.ok("race.sector-flags"));
  const inScope = lmuSectorsInScope(frame, scope);
  const state = enumCode(frame.ok("race.yellow-flag-state"));
  if (state === LMU_RACE_HALT_STATE) return { flag: "red", evidence: ["race.yellow-flag-state"], raceWide: true };
  if (state !== undefined && Object.hasOwn(LMU_YELLOW_STATES, state)) {
    const named = inScope === undefined ? lmuSectorFields(active) : outOfScopeField(active);
    return { flag: "yellow", evidence: ["race.yellow-flag-state"], raceWide: true, ...named };
  }
  const scoped = inScope === undefined ? active : active.filter((sector) => inScope.includes(sector));
  // With no yellow in scope, the end of a race-wide stop or caution still has to say where the track is not green.
  const carried = scoped.length > 0 ? [] : last.raceWide ? active : active.filter((sector) => last.carriedSectors?.includes(sector));
  const relevant = scoped.length > 0 ? scoped : carried;
  // A sector left and cleared in the same frame counts as left, so its clear stays unspoken too.
  const left = inScope === undefined ? [] : without(last.observedSectors ?? [], [...inScope, ...(last.carriedSectors ?? []), ...active]);
  const outOfScope = outOfScopeField([...without(active, relevant), ...left]);
  if (relevant.length > 0) return { flag: "yellow", evidence: ["race.sector-flags"], ...lmuSectorFields(relevant), ...outOfScope, carriedSectors: carried };
  const primary = enumCode(frame.ok("race.primary-flag"));
  if (primary === LMU_PRIMARY_BLUE) return { flag: "blue", evidence: ["race.primary-flag"] };
  if (primary === LMU_PRIMARY_GREEN && active.length > 0) return { flag: last.observed === "yellow" ? "yellow" : "green", evidence: ["race.sector-flags"], scopedOut: true, ...outOfScope };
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
  ["black", IRSDK_FLAGS.disqualify],
  // A furled black flag is a slow-down order even when the black bit comes with it.
  ["slow_down", IRSDK_FLAGS.furled],
  ["black", IRSDK_FLAGS.black],
  ["repair", IRSDK_FLAGS.repair],
  ["yellow", IRSDK_FLAGS.yellow | IRSDK_FLAGS.yellowWaving | IRSDK_FLAGS.caution | IRSDK_FLAGS.cautionWaving],
  ["blue", IRSDK_FLAGS.blue],
  ["debris", IRSDK_FLAGS.debris],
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
  const { flag: current, evidence, sector, sectors, scopedOut, outOfScopeSectors, raceWide, carriedSectors } = read(input.frame);
  if (current !== undefined) Object.assign(state, { raceWide, carriedSectors });
  const activeSectors = flagActiveSectors(sector, sectors);
  const sectorKey = activeSectors.join(",");
  if (!state.armed) { state.armed = true; state.observed = current; state.observedSectorKey = sectorKey; state.observedSectors = activeSectors; state.scopedOut = scopedOut; return; }
  if (current === undefined) { emitLostFlag(state, emit, evidence); return; }
  const sameYellow = current !== "yellow" || state.scopedOut === scopedOut;
  if (Object.is(current, state.observed) && state.observedSectorKey === sectorKey && sameYellow && !state.lost) { state.scopedOut = scopedOut; return; }
  const previous = state.observed;
  const clearedSectors = without(clearedYellowSectors(current, previous, state.observedSectors ?? [], activeSectors), outOfScopeSectors ?? []);
  state.observed = current;
  state.observedSectorKey = sectorKey;
  state.observedSectors = activeSectors;
  state.scopedOut = scopedOut;
  state.lost = false;
  emit("flag-change", { ...flagChangePayload(previous, current, sector, sectors, clearedSectors), ...(scopedOut ? { scopedOut } : {}), ...(outOfScopeSectors ? { outOfScopeSectors } : {}) }, evidence);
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
  requires: ["race.primary-flag", "race.yellow-flag-state"], readiness: [], optional: ["race.sector-flags", "timing.sector.current-index"],
  emits: ["flag-change"],
  createState: createFlagState,
  run: (input, state, emit) => stepFlagChange(input, state, emit, (frame) => lmuReading(frame, input.context.flagSectorScope ?? "all", state)),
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
