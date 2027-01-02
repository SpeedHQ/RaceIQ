import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { StrategyFuelUnit } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import { type PitStopRecord, type RacePlanExecution, upcomingStopLaps } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { AdaptivePitWindow } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import { planRefuelAtStop } from "./race-plan-projection";

export interface RaceLineInput {
  /** Lap being driven, counted from 1. */
  lap: number | null;
  /** Share of that lap already driven. */
  lapShare: number;
  race: boolean;
  inPit: boolean;
  refuels: boolean;
  pit: LivePitData | null;
  pitFuelUnit: StrategyFuelUnit;
  plan: RacePlan | null;
  /** Fuel in the tank, in the plan's unit. */
  planFuel: number | null;
  execution: RacePlanExecution | null;
  pitStops: readonly PitStopRecord[];
  window: AdaptivePitWindow | null;
  /** Laps until the first tire reaches its cliff and dead thresholds, 0 once it is past them. */
  tireCliffLaps: number | null;
  tireDeadLaps: number | null;
  /** Laps a full tank lasts; null when the tank size or the use per lap is unknown. */
  fullTankLaps: number | null;
}

export type TireLimitKind = "cliff" | "dead";

interface TireLimit { kind: TireLimitKind; position: number; lap: number }

export interface StopService {
  fuel: { amount: number; unit: StrategyFuelUnit } | null;
  /** Null when no plan says. */
  changeTires: boolean | null;
}

export type PitCall =
  | { phase: "unknown" }
  | { phase: "practice"; laps: number | null }
  | { phase: "pit"; service: StopService }
  /** Without a plan: laps until fuel or tires force a stop. */
  | { phase: "estimate"; laps: number; limitedBy: "fuel" | "tires" | null; window: { from: number; to: number } | null }
  | { phase: "before" | "open" | "due"; stopLap: number; laps: number }
  /** No further stop; laps counts the current one, like the race status, and is null while the race length is unknown. */
  | { phase: "last"; laps: number | null };

export interface RaceLineStop {
  lap: number;
  state: "done" | "next" | "later";
  service: StopService;
  lostSeconds: number | null;
}

/** Positions count laps from 1 at the start: lap 5 begins at 5 and a stop at the end of lap 5 is at 6. */
export interface RaceLine {
  call: PitCall;
  lap: number | null;
  position: number | null;
  end: number;
  stops: RaceLineStop[];
  windows: { from: number; to: number }[];
  /** Last lap to stop on without a plan. */
  pitBy: number | null;
  /** margin: laps of fuel beyond the next stop or the finish, negative when short, null when there is nothing to reach. */
  fuelLimit: { position: number; lap: number; laps: number; margin: number | null } | null;
  /** Where the fitted tires reach each threshold when they are not changed. */
  tireLimits: TireLimit[];
  finishLap: number | null;
}

const RACE_SESSION = /(^|[-_ ])race/i;
const OTHER_SESSION = /practice|qualif|shootout|superpole|warm-?up|test|hot|time|cruise/i;

/** Sessions of an unknown type count as races, because some games never send one. */
export function isRaceSession(type: string | number | undefined): boolean {
  return typeof type !== "string" || RACE_SESSION.test(type) || !OTHER_SESSION.test(type);
}

const NO_SERVICE: StopService = { fuel: null, changeTires: null };

function finite(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) && value >= 0 ? value : null;
}

function reportedFinishLap(lap: number, pit: LivePitData | null): number | null {
  const remaining = finite(pit?.raceLapsRemaining);
  return remaining == null ? null : lap + Math.max(1, Math.ceil(remaining)) - 1;
}

/** Null for a race over a set time, whose lap count is only an estimate. */
function plannedLapCount(plan: RacePlan | null): number | null {
  return plan && plan.raceLength?.mode !== "time" ? plan.totalLaps : null;
}

function finishLapOf({ race, lap, pit, plan, execution }: RaceLineInput): number | null {
  if (!race || lap == null) return null;
  if (execution?.liveFinishLap != null) return execution.liveFinishLap;
  const lapCount = pit?.raceLapsRemainingSource === "laps" ? null : plannedLapCount(plan);
  if (lapCount == null) return reportedFinishLap(lap, pit);
  return lapCount >= lap ? lapCount : null;
}

function plannedStopLaps({ race, plan, execution }: RaceLineInput, finishLap: number | null): number[] {
  if (!race || !plan) return [];
  const laps = upcomingStopLaps(execution) ?? plan.stints.slice(0, -1).map((stint) => stint.endLap);
  return finishLap == null ? laps : laps.filter((lap) => lap < finishLap);
}

/** Service that starts the given stint of the plan. */
function plannedService({ plan, refuels }: RaceLineInput, stintIndex: number): StopService {
  const stint = plan?.stints[stintIndex];
  if (!plan || !stint) return NO_SERVICE;
  const amount = refuels ? planRefuelAtStop(plan, stintIndex - 1) : null;
  return { fuel: amount == null ? null : { amount, unit: plan.fuelUnit }, changeTires: stint.changeTires !== false };
}

function fuelLimitOf(input: RaceLineInput, position: number, targetLap: number | null): RaceLine["fuelLimit"] {
  const laps = finite(input.pit?.fuelLapsRemaining);
  if (laps == null) return null;
  const limit = position + laps;
  const margin = targetLap == null ? null : Math.round((limit - (targetLap + 1)) * 10) / 10;
  return { position: limit, lap: Math.floor(limit), laps, margin };
}

function tireLimitsOf({ tireCliffLaps, tireDeadLaps }: RaceLineInput, position: number): TireLimit[] {
  return ([["cliff", tireCliffLaps], ["dead", tireDeadLaps]] as const).flatMap(([kind, value]) => {
    const laps = finite(value);
    return laps == null ? [] : [{ kind, position: position + laps, lap: Math.floor(position + laps) }];
  });
}

function timelineEnd(finishLap: number | null, positions: readonly (number | null)[]): number {
  if (finishLap != null) return finishLap + 1;
  const last = Math.max(1, ...positions.filter((position) => position != null));
  return Math.ceil(last / 5) * 5 + 1;
}

/** Stint the car will leave the pits on. The server records a stop only when a lap ends, so its count can be one behind. */
function stintAfterVisit(lap: number, currentIndex: number, passed: readonly number[], upcoming: readonly number[], recorded: readonly PitStopRecord[]): number | null {
  if (recorded.some((stop) => stop.lap >= lap - 1)) return currentIndex;
  if (passed.at(-1) === lap - 1) return currentIndex + passed.length;
  return upcoming.length > 0 ? currentIndex + passed.length + 1 : null;
}

function unplannedService({ refuels, pit, pitFuelUnit }: RaceLineInput): StopService {
  const amount = refuels ? finite(pit?.fuelToAdd) : null;
  return { fuel: amount == null ? null : { amount, unit: pitFuelUnit }, changeTires: null };
}

function visitService(input: RaceLineInput, stintIndex: number | null): StopService {
  if (!input.plan) return unplannedService(input);
  if (stintIndex == null) return NO_SERVICE;
  const planned = plannedService(input, stintIndex);
  const target = input.plan.stints[stintIndex]?.startFuel;
  if (!input.refuels || target == null || input.planFuel == null) return planned;
  return { ...planned, fuel: { amount: Math.max(0, target - input.planFuel), unit: input.plan.fuelUnit } };
}

const lastStintCall = (lap: number, finishLap: number | null): PitCall => ({ phase: "last", laps: finishLap == null ? null : finishLap - lap + 1 });

interface FreeStop { pitBy: number; window: RaceLine["windows"][number] | null }

function unplannedCall(pit: LivePitData | null, lap: number, position: number, stop: FreeStop | null, finishLap: number | null): PitCall {
  if (pit?.pitRequired === false) return lastStintCall(lap, finishLap);
  if (!stop || pit?.pitInLaps == null) return { phase: "unknown" };
  if (stop.pitBy <= lap) return { phase: "due", stopLap: lap, laps: 0 };
  const pastCliff = stop.window != null && pit.limitedBy !== "fuel" && lap >= stop.window.from;
  return { phase: "estimate", laps: pastCliff ? stop.pitBy + 1 - position : pit.pitInLaps, limitedBy: pit.limitedBy, window: stop.window };
}

const closesBy = ({ latestLap }: AdaptivePitWindow, lap: number) => latestLap != null && latestLap <= lap;

function plannedCall(window: AdaptivePitWindow | null, lap: number, nextStop: number | null, finishLap: number | null): PitCall {
  if (window?.state === "overdue") return { phase: "due", stopLap: lap, laps: 0 };
  if (nextStop == null) return lastStintCall(lap, finishLap);
  const open = window?.state === "open";
  if (nextStop <= lap || (open && closesBy(window, lap))) return { phase: "due", stopLap: lap, laps: 0 };
  return { phase: open ? "open" : "before", stopLap: nextStop, laps: nextStop - lap };
}

/** Lap the fuel has to last to; null when there is nothing to measure against. */
function fuelTarget({ plan, refuels }: RaceLineInput, call: PitCall, finishLap: number | null): number | null {
  if (call.phase === "last") return finishLap;
  if (!plan || (call.phase !== "before" && call.phase !== "open" && call.phase !== "due")) return null;
  return refuels ? call.stopLap : finishLap;
}

function nextStopWindow(window: AdaptivePitWindow | null): RaceLine["windows"] {
  if (window?.state !== "upcoming" && window?.state !== "open") return [];
  return window.earliestLap != null && window.latestLap != null ? [{ from: window.earliestLap, to: window.latestLap }] : [];
}

function laterStopWindows(execution: RacePlanExecution | null, laterStops: readonly number[]): RaceLine["windows"] {
  if (execution?.active !== "recalculated") return [];
  return laterStops.flatMap((lap) => {
    const window = execution.recalculated?.stopWindows.find((candidate) => candidate.ideal === lap);
    return window ? [{ from: window.earliest, to: window.latest }] : [];
  });
}

function doneStops(recorded: readonly PitStopRecord[], passed: readonly number[]): RaceLineStop[] {
  const latest = recorded.at(-1)?.lap ?? 0;
  return [
    ...recorded.map((stop) => ({ lap: stop.lap, state: "done" as const, service: NO_SERVICE, lostSeconds: stop.measured?.totalLossSeconds ?? null })),
    ...passed.filter((lap) => lap > latest).map((lap) => ({ lap, state: "done" as const, service: NO_SERVICE, lostSeconds: null })),
  ];
}

function fuelLimitedRange(fullTankLaps: number | null, limit: number, finishLap: number | null): RaceLine["windows"][number] {
  // One stop is enough from the first lap on which a full tank reaches the finish.
  const earliest = finishLap != null && fullTankLaps != null ? Math.max(1, Math.ceil(finishLap - fullTankLaps)) : limit;
  return { from: earliest, to: limit };
}

function tireLimitedRange({ pit, refuels, tireDeadLaps }: RaceLineInput, limit: number, lastLapWithin: (laps: number) => number): RaceLine["windows"][number] {
  const ends = [refuels ? finite(pit?.fuelLapsRemaining) : null, finite(tireDeadLaps)].filter((laps) => laps != null);
  return { from: limit, to: ends.length > 0 ? Math.max(limit, lastLapWithin(Math.min(...ends))) : limit };
}

/** Without a plan: the lap to stop on, and the laps a stop can wait or come early. */
function freeStop(input: RaceLineInput, lap: number, position: number, finishLap: number | null): FreeStop | null {
  const { race, plan, pit } = input;
  const pitInLaps = finite(pit?.pitInLaps);
  if (!race || plan || pit?.pitRequired === false || pitInLaps == null) return null;
  const beforeFinish = finishLap == null ? Infinity : finishLap - 1;
  const lastLapWithin = (laps: number) => Math.max(lap, Math.min(beforeFinish, Math.floor(position + laps) - 1));
  const limit = lastLapWithin(pitInLaps);
  const window = pit?.limitedBy === "fuel" ? fuelLimitedRange(input.fullTankLaps, limit, finishLap) : tireLimitedRange(input, limit, lastLapWithin);
  return { pitBy: lap < limit ? limit : window.to, window: window.from < window.to ? window : null };
}

interface StopProgress {
  passed: readonly number[];
  upcoming: readonly number[];
  recorded: readonly PitStopRecord[];
  currentIndex: number;
}

function pitCallOf(input: RaceLineInput, lap: number, position: number, finishLap: number | null, { passed, upcoming, recorded, currentIndex }: StopProgress, free: FreeStop | null): PitCall {
  const { race, inPit, pit, plan, window } = input;
  if (!race) return { phase: "practice", laps: finite(pit?.fuelLapsRemaining) };
  if (inPit) return { phase: "pit", service: visitService(input, stintAfterVisit(lap, currentIndex, passed, upcoming, recorded)) };
  if (plan) return plannedCall(window, lap, upcoming[0] ?? null, finishLap);
  return unplannedCall(pit, lap, position, free, finishLap);
}

function raceStops(input: RaceLineInput, call: PitCall, { passed, upcoming, recorded, currentIndex }: StopProgress): RaceLineStop[] {
  if (!input.race) return [];
  const firstStint = currentIndex + passed.length + 1;
  return [
    ...doneStops(recorded, input.execution ? passed : []),
    ...upcoming.map((stop, index): RaceLineStop => ({
      lap: index === 0 && call.phase === "due" ? call.stopLap : stop, state: index === 0 ? "next" : "later", service: plannedService(input, firstStint + index), lostSeconds: null,
    })),
  ];
}

/** The pit call and the race timeline from one set of values, so the two cards never disagree. */
export function buildRaceLine(input: RaceLineInput): RaceLine {
  const { lap, execution, window } = input;
  if (lap == null) return { call: { phase: "unknown" }, lap, position: null, end: timelineEnd(null, []), stops: [], windows: [], pitBy: null, fuelLimit: null, tireLimits: [], finishLap: null };
  const position = lap + input.lapShare;
  const finishLap = finishLapOf(input);
  const planned = plannedStopLaps(input, finishLap);
  const passed = planned.filter((stop) => stop < lap);
  const upcoming = planned.filter((stop) => stop >= lap);
  const progress: StopProgress = { passed, upcoming, recorded: execution?.stops ?? input.pitStops, currentIndex: execution?.currentPlanStintIndex ?? 0 };
  const free = freeStop(input, lap, position, finishLap);
  const pitBy = free?.pitBy ?? null;
  const call = pitCallOf(input, lap, position, finishLap, progress, free);
  const fuelLimit = fuelLimitOf(input, position, fuelTarget(input, call, finishLap));
  const tireLimits = tireLimitsOf(input, position);
  const windows = [...(free?.window ? [free.window] : []), ...(upcoming.length > 0 ? nextStopWindow(window) : []), ...laterStopWindows(execution, upcoming.slice(1))];
  const stops = raceStops(input, call, progress);
  const end = timelineEnd(finishLap, [position, fuelLimit?.position ?? null, pitBy == null ? null : pitBy + 1, ...tireLimits.map((limit) => limit.position), ...stops.map((stop) => stop.lap + 1), ...windows.map((shown) => shown.to + 1)]);
  return { call, lap, position, end, stops, windows, pitBy, fuelLimit, tireLimits, finishLap };
}

interface TimelineLabel {
  id: string;
  /** Left edge of the label and position of its mark, in pixels. */
  x: number;
  width: number;
}

/**
 * Row of each label above the line: 0, 1, or null when it is left out.
 * Labels use the second row where the first is taken. When two rows are not enough,
 * only the kept ones stay, the first of them first.
 */
export function placeTimelineLabels(labels: readonly TimelineLabel[], keepIds: readonly string[], firstRow: 0 | 1 = 0): Map<string, 0 | 1 | null> {
  const placed: { x: number; end: number; row: 0 | 1 }[] = [];
  const crosses = (label: TimelineLabel, row: 0 | 1) => placed.some((other) => {
    const end = label.x + label.width;
    if (other.row === row) return label.x < other.end && other.x < end;
    // A first-row mark runs down through the second row.
    return row === 0 ? other.x < label.x && label.x < other.end : label.x < other.x && other.x < end;
  });
  const place = (label: TimelineLabel): 0 | 1 | null => {
    const row = ([0, 1] as const).find((candidate) => candidate >= firstRow && !crosses(label, candidate));
    if (row == null) return null;
    placed.push({ x: label.x, end: label.x + label.width, row });
    return row;
  };
  const rows = new Map([...labels].sort((left, right) => left.x - right.x).map((label) => [label.id, place(label)] as const));
  if (![...rows.values()].includes(null)) return rows;
  placed.length = 0;
  for (const { id } of labels) rows.set(id, null);
  for (const id of keepIds) {
    const label = labels.find((candidate) => candidate.id === id);
    if (label) rows.set(id, place(label));
  }
  return rows;
}

interface LabelBelow {
  id: string;
  /** Position of the mark, whose line runs down from the race line to its label, in pixels. */
  x: number;
  width: number;
  opensLeft: boolean;
}

/** The highest free row for each label below the race line, so that no line runs through a label. */
export function placeLabelsBelow(labels: readonly LabelBelow[]): Map<string, number> {
  const placed: { x: number; from: number; to: number; row: number }[] = [];
  return new Map(labels.map(({ id, x, width, opensLeft }) => {
    const from = opensLeft ? x - width : x;
    const to = from + width;
    const isFree = (row: number) => !placed.some((other) =>
      (other.row === row && from < other.to && other.from < to)
      || (other.row >= row && from < other.x && other.x < to)
      || (other.row <= row && other.from < x && x < other.to));
    let row = 0;
    while (row < placed.length && !isFree(row)) row++;
    placed.push({ x, from, to, row });
    return [id, row];
  }));
}
