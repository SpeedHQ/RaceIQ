import type { GameId } from "@raceiq/shared/games/ids";
import type { FourWheels, StintSummary, StrategyFuelUnit } from "@raceiq/shared/racing/live/strategy";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import type { RacePlanBaseline, RacePlanInput, RacePlanStintInput } from "@raceiq/shared/racing/strategy/race-plan";
import { generateRacePlanStints } from "./generate-race-plan";
import { planningRate } from "./planning-rate";
import {
  compoundFeasibleForWetness,
  defaultMinPitStops,
  meetsF1TwoCompoundRule,
  supportsRaceRefueling,
  wettestWetness,
} from "./race-rules";
import type {
  DamageState,
  ForecastSample,
  PaceCell,
  PaceEvidence,
  PlanProjection,
  RankedPlan,
  WetnessBucket,
} from "@raceiq/shared/racing/strategy/race-time-strategy";

const EPS = 1e-9;
const TIME_EPS = 1e-7;
const MIN_BURN_GAP = 1e-4;
const NULL_COMPOUND_KEY = "\u0000";

type CompoundValue = string | null;
type ConditionsSource = "forecast" | "driver" | "default";

interface OptimizeRacePlanRates {
  fuelPerLap?: number | null;
  energyPerLap?: number | null;
  wearPerLap?: Record<string, number>;
}

export interface OptimizeRacePlanInput extends RacePlanInput {
  baseline?: RacePlanBaseline | null;
  rates?: OptimizeRacePlanRates;
  measuredStintAgeLaps?: Record<string, number>;
}

interface OptimizeRacePlanEvidence extends PaceEvidence {
  baseline?: RacePlanBaseline | null;
  rates?: OptimizeRacePlanRates;
  measuredStintAgeLaps?: Record<string, number>;
}

interface OptimizeRacePlanDamage {
  damaged?: boolean;
  status?: "none" | "measuring" | "measured";
  costSecondsPerLap?: number | null;
  costStandardError?: number | null;
  repairSeconds?: number | null;
}

export interface OptimizeRacePlanState {
  lap?: number;
  completedLaps?: number;
  fuel?: number | null;
  wear?: FourWheels<number | null>;
  compounds?: FourWheels<string | null>;
  fittedCompounds?: FourWheels<string | null>;
  tyreAgeLaps?: FourWheels<number | null>;
  stopsMade?: number;
  damage?: OptimizeRacePlanDamage | DamageState | null;
}

type RacePlanOptimizeErrorCode = "invalid-pit-stop-limits" | "limit-cannot-be-met" | "no-feasible-plan";
type RacePlanLimitName = "minPitStops" | "maxPitStops";
type RacePlanOptimizeConstraint = "fuel" | "tyres" | "energy" | "compounds" | "laps" | "stints";

interface RacePlanOptimizeFailure {
  code: RacePlanOptimizeErrorCode;
  limit: RacePlanLimitName | null;
  constraint: RacePlanOptimizeConstraint | null;
  message: string;
}

class RacePlanOptimizeError extends Error {
  readonly code: RacePlanOptimizeErrorCode;
  readonly limit: RacePlanLimitName | null;
  readonly constraint: RacePlanOptimizeConstraint | null;

  constructor(failure: RacePlanOptimizeFailure) {
    super(failure.message);
    this.name = "RacePlanOptimizeError";
    this.code = failure.code;
    this.limit = failure.limit;
    this.constraint = failure.constraint;
  }
}

export type OptimizeRacePlanResult =
  | { ok: true; plans: RankedPlan[] }
  | { ok: false; error: RacePlanOptimizeFailure };

const wholeLaps = (value: number): number => Math.floor(value + Number.EPSILON * Math.max(1, Math.abs(value)) * 4);

const compoundKey = (compound: CompoundValue): string => compound === null ? NULL_COMPOUND_KEY : `s:${compound}`;

function finiteRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function rateLookup(record: Record<string, number> | undefined, compound: CompoundValue): number | undefined {
  if (!record) return undefined;
  if (compound === null) {
    for (const key of ["", "null", "none"]) {
      const value = record[key];
      if (finiteRate(value)) return value;
    }
    return undefined;
  }
  const exact = record[compound];
  if (finiteRate(exact)) return exact;
  const lower = compound.toLowerCase();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === lower && finiteRate(value)) return value;
  }
  return undefined;
}

function loadableFuel(value: number, unit: StrategyFuelUnit, capacity: number): number {
  const steps = unit === "L" ? 10 : 1000;
  return Math.min(capacity, Math.ceil(value * steps - 1e-9) / steps);
}

function displayCompound(compound: CompoundValue): string {
  if (compound === null) return "No compound";
  if (compound.length === 0) return compound;
  return compound[0]!.toUpperCase() + compound.slice(1);
}

function buildLabel(stops: number, compounds: readonly CompoundValue[]): string {
  const stopText = stops === 0 ? "0 stops" : stops === 1 ? "1 stop" : `${stops} stops`;
  const first = compounds[0] ?? null;
  if (compounds.length === 1) return `${stopText} · ${displayCompound(first)}`;
  if (compounds.length >= 3 && compounds.every((compound) => compoundKey(compound) === compoundKey(first))) {
    return `${stopText} · ${displayCompound(first)} × ${compounds.length}`;
  }
  return `${stopText} · ${compounds.map(displayCompound).join(" – ")}`;
}

interface DriverSegment {
  startLap: number;
  endLap: number;
  wetness: WetnessBucket;
}

interface ForecastInterval {
  t0: number;
  t1: number;
  wetness: WetnessBucket;
}

interface DamageInfo {
  costPerLap: number;
  costStandardError: number;
  repairSeconds: number | null;
}

interface InitialRaceState {
  compound: CompoundValue;
  compounds: FourWheels<string | null>;
  wearMean: number;
  wearMax: number;
  tyreAge: number;
  fuel: number | null;
}

interface Context {
  input: OptimizeRacePlanInput;
  evidence: OptimizeRacePlanEvidence;
  baseline: RacePlanBaseline | null;
  gameId: GameId;
  totalLaps: number;
  completedLaps: number;
  remainingLaps: number;
  live: boolean;
  stopsMade: number;
  fuelUnit: StrategyFuelUnit;
  capacity: number;
  reserve: number;
  energyReserveFraction: number;
  safetyMargin: number;
  fuelRate: number | null;
  energyRate: number | null;
  refueling: boolean;
  pitTime: PaceEvidence["pitTime"];
  thresholds: (compound: string) => TireThresholds;
  cells: PaceCell[];
  cellsByCondition: Map<WetnessBucket, Map<CompoundValue, PaceCell | null>>;
  wearRates: Map<string, number>;
  durability: Map<string, number>;
  baseMin: Map<string, number>;
  measuredAge: Map<string, number>;
  driverSegments: DriverSegment[];
  defaultCondition: WetnessBucket;
  forecast: ForecastInterval[];
  initial: InitialRaceState | null;
  startingCompound: CompoundValue | undefined;
  damage: DamageInfo | null;
}

function optimizeFailure(
  code: RacePlanOptimizeErrorCode,
  message: string,
  limit: RacePlanLimitName | null = null,
  constraint: RacePlanOptimizeConstraint | null = null,
): RacePlanOptimizeError {
  return new RacePlanOptimizeError({ code, limit, constraint, message });
}

function conditionForRange(ctx: Context, startLap: number, endLap: number, startSec: number, endSec: number): { wetness: WetnessBucket; source: ConditionsSource } {
  let driver: WetnessBucket | null = null;
  for (const segment of ctx.driverSegments) {
    if (segment.startLap <= endLap && segment.endLap >= startLap) {
      driver = driver === null ? segment.wetness : wettestWetness(driver, segment.wetness);
    }
  }
  if (driver !== null) return { wetness: driver, source: "driver" };
  if (ctx.forecast.length > 0) {
    let wet: WetnessBucket | null = null;
    for (const sample of ctx.forecast) {
      if (sample.t0 < endSec - EPS && sample.t1 > startSec + EPS) {
        wet = wet === null ? sample.wetness : wettestWetness(wet, sample.wetness);
      }
    }
    if (wet !== null) return { wetness: wet, source: "forecast" };
  }
  return { wetness: ctx.defaultCondition, source: "default" };
}

function findCell(ctx: Context, compound: CompoundValue, wetness: WetnessBucket): PaceCell | null {
  let byCompound = ctx.cellsByCondition.get(wetness);
  if (!byCompound) {
    byCompound = new Map();
    ctx.cellsByCondition.set(wetness, byCompound);
  }
  let cell = byCompound.get(compound);
  if (cell === undefined) {
    cell = selectCell(ctx, compound, wetness);
    byCompound.set(compound, cell);
  }
  return cell;
}

function selectCell(ctx: Context, compound: CompoundValue, wetness: WetnessBucket): PaceCell | null {
  const sameCompound = ctx.cells.filter((cell) => compoundKey(cell.compound) === compoundKey(compound));
  if (sameCompound.length === 0) return null;
  if (wetness === "unknown") {
    const unknown = sameCompound.find((cell) => cell.wetness === "unknown");
    if (unknown) return unknown;
    return sameCompound.slice().sort((a, b) => a.baseLapSeconds - b.baseLapSeconds)[0] ?? null;
  }
  const exact = sameCompound.find((cell) => cell.wetness === wetness);
  if (exact) return exact;
  return sameCompound.find((cell) => cell.wetness === "unknown") ?? null;
}

function allowedCompounds(ctx: Context, wetness: WetnessBucket): CompoundValue[] {
  const seen = new Map<string, CompoundValue>();
  for (const cell of ctx.cells) {
    const key = compoundKey(cell.compound);
    if (seen.has(key)) continue;
    if (!compoundFeasibleForWetness(ctx.gameId, cell.compound, wetness)) continue;
    if (findCell(ctx, cell.compound, wetness) == null) continue;
    seen.set(key, cell.compound);
  }
  return [...seen.values()].sort((a, b) => (a ?? "").localeCompare(b ?? ""));
}

function compareSofter(ctx: Context, a: CompoundValue, b: CompoundValue): number {
  if (compoundKey(a) === compoundKey(b)) return 0;
  const baseA = ctx.baseMin.get(compoundKey(a)) ?? Number.POSITIVE_INFINITY;
  const baseB = ctx.baseMin.get(compoundKey(b)) ?? Number.POSITIVE_INFINITY;
  if (Math.abs(baseA - baseB) > EPS) return baseA < baseB ? -1 : 1;
  const wearA = ctx.wearRates.get(compoundKey(a)) ?? 0;
  const wearB = ctx.wearRates.get(compoundKey(b)) ?? 0;
  if (Math.abs(wearA - wearB) > EPS) return wearA > wearB ? -1 : 1;
  return (a ?? "").localeCompare(b ?? "");
}

function compoundDurability(ctx: Context, compound: CompoundValue): number {
  return ctx.durability.get(compoundKey(compound)) ?? 1e9;
}

interface RunInfo {
  id: number;
  compound: CompoundValue;
  startJ: number;
  endJ: number;
  startWearMean: number;
  startWearMax: number;
  startAge: number;
  wearRate: number;
  wearSlope: number;
  maxLaps: number;
  measuredAge: number;
  standardError: number;
}

interface PlanSetup {
  ctx: Context;
  seq: CompoundValue[];
  fresh: boolean[];
  cells: PaceCell[];
  conditions: WetnessBucket[];
  runs: RunInfo[];
  runOfStint: number[];
  maxStintLaps: number[];
  maxRunLaps: number[];
  positionSensitive: boolean;
}

interface PlanEvaluation {
  lengths: number[];
  driveTimes: number[];
  stintStart: number[];
  stintEnd: number[];
  stopLosses: number[];
  totalDrive: number;
  pitSeconds: number;
  marginSeconds: number;
  total: number;
  confidence: "measured" | "low";
}

interface Candidate {
  key: string;
  futureStops: number;
  seq: CompoundValue[];
  fresh: boolean[];
  conditions: WetnessBucket[];
  sources: ConditionsSource[];
  lengths: number[];
  repairFlags: boolean[];
  setup: PlanSetup;
  evaluation: PlanEvaluation;
  stints: RacePlanStintInput[];
  projection: PlanProjection;
  label: string;
  durability: number;
}

export function pitLossForService(ctx: Pick<Context, "refueling" | "pitTime">, fuelAdded: number, tyresChanged: boolean, energyAdded: number, repairSeconds = 0): { variable: number; loss: number; hasService: boolean } {
  const fuelTerm = ctx.refueling && fuelAdded > 0 ? ctx.pitTime.fuelSecondsPerUnit * fuelAdded : 0;
  const tyreTerm = tyresChanged ? ctx.pitTime.tyreChangeSeconds : 0;
  const energyTerm = energyAdded > 0 ? ctx.pitTime.energySecondsPerFraction * energyAdded : 0;
  const variable = ctx.pitTime.serviceComposition === "max"
    ? Math.max(fuelTerm, tyreTerm) + energyTerm
    : fuelTerm + tyreTerm + energyTerm;
  const hasService = (ctx.refueling && fuelAdded > 0) || tyresChanged || energyAdded > 0;
  return { variable, loss: ctx.pitTime.laneLossSeconds + ctx.pitTime.serviceBaseSeconds + variable + repairSeconds, hasService };
}

function findProbeCell(ctx: Context, compound: CompoundValue): PaceCell | null {
  const sameCompound = ctx.cells.filter((cell) => compoundKey(cell.compound) === compoundKey(compound) && Number.isFinite(cell.baseLapSeconds));
  if (sameCompound.length === 0) return null;
  return sameCompound.slice().sort((a, b) => a.baseLapSeconds - b.baseLapSeconds)[0] ?? null;
}

function buildSetup(ctx: Context, seq: CompoundValue[], fresh: boolean[], conditions: WetnessBucket[]): PlanSetup | null {
  const cells: PaceCell[] = [];
  for (let j = 0; j < seq.length; j++) {
    const exact = findCell(ctx, seq[j]!, conditions[j]!);
    const cell = exact ?? findProbeCell(ctx, seq[j]);
    if (!cell || !Number.isFinite(cell.baseLapSeconds)) return null;
    cells.push(cell);
  }

  const runs: RunInfo[] = [];
  const runOfStint: number[] = [];
  for (let j = 0; j < seq.length; j++) {
    const startsRun = j === 0 || fresh[j]!;
    if (startsRun) {
      const cell = cells[j]!;
      if (j > 0 && compoundKey(seq[j]!) !== compoundKey(seq[j - 1]!) && !fresh[j]) return null;
      const wearRate = ctx.wearRates.get(compoundKey(seq[j]!)) ?? 0;
      const cliffs = ctx.thresholds(seq[j] ?? "default");
      const cliff = cliffs?.cliffPct;
      const maxWear = Number.isFinite(cliff) ? 1 - cliff / 100 : 0;
      const liveInitial = ctx.live && j === 0 ? ctx.initial : null;
      const startWearMean = liveInitial ? liveInitial.wearMean : 0;
      const startWearMax = liveInitial ? liveInitial.wearMax : 0;
      const startAge = liveInitial ? liveInitial.tyreAge : 0;
      let maxLaps = Number.POSITIVE_INFINITY;
      if (wearRate > 0) {
        if (maxWear - startWearMax < -EPS) return null;
        maxLaps = wholeLaps((maxWear - startWearMax) / wearRate);
      }
      runs.push({
        id: runs.length,
        compound: seq[j]!,
        startJ: j,
        endJ: j,
        startWearMean,
        startWearMax,
        startAge,
        wearRate,
        wearSlope: cell.wearSlope ?? 0,
        maxLaps,
        measuredAge: ctx.measuredAge.get(compoundKey(seq[j]!)) ?? cell.laps,
        standardError: cell.standardError,
      });
      runOfStint.push(runs.length - 1);
    } else {
      if (compoundKey(seq[j]!) !== compoundKey(seq[j - 1]!)) return null;
      const run = runs[runs.length - 1]!;
      run.endJ = j;
      runOfStint.push(run.id);
    }
  }

  const maxRunLaps = runs.map((run) => run.maxLaps);
  for (const run of runs) {
    if (run.maxLaps < run.endJ - run.startJ + 1) return null;
  }

  const fuelCapLaps = (() => {
    if (!ctx.refueling) return ctx.remainingLaps;
    if (ctx.fuelRate == null || ctx.fuelRate <= 0) return ctx.remainingLaps;
    return ctx.capacity === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : wholeLaps((ctx.capacity - ctx.reserve) / ctx.fuelRate);
  })();
  const energyCapLaps = ctx.energyRate != null && ctx.energyRate > 0
    ? wholeLaps((1 - ctx.energyReserveFraction) / ctx.energyRate)
    : ctx.remainingLaps;

  const maxStintLaps: number[] = [];
  for (let j = 0; j < seq.length; j++) {
    let fuelCap = fuelCapLaps;
    if (ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0 && j === 0 && ctx.live && ctx.initial?.fuel != null) {
      fuelCap = wholeLaps((ctx.initial.fuel - ctx.reserve) / ctx.fuelRate);
    }
    const cap = Math.min(ctx.remainingLaps, fuelCap, energyCapLaps);
    if (!Number.isFinite(cap) && cap !== Number.POSITIVE_INFINITY) return null;
    if (cap < 1) return null;
    maxStintLaps.push(Number.isFinite(cap) ? Math.floor(cap) : ctx.remainingLaps);
  }

  return {
    ctx,
    seq,
    fresh,
    cells,
    conditions,
    runs,
    runOfStint,
    maxStintLaps,
    maxRunLaps,
    positionSensitive: false,
  };
}

function serviceMarginal(setup: PlanSetup, j: number, length: number): number {
  const ctx = setup.ctx;
  const at = (value: number) => {
    const fuelAdded = ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0 ? value * ctx.fuelRate : 0;
    const energyAdded = ctx.energyRate != null && ctx.energyRate > 0 ? value * ctx.energyRate : 0;
    return pitLossForService(ctx, fuelAdded, setup.fresh[j]!, energyAdded).variable;
  };
  return at(length + 1) - at(length);
}

function marginalFor(setup: PlanSetup, lengths: number[], runTotals: number[], j: number): number {
  const ctx = setup.ctx;
  const cell = setup.cells[j]!;
  const run = setup.runs[setup.runOfStint[j]!]!;
  const length = lengths[j]!;
  let marginal = cell.baseLapSeconds;
  marginal += run.wearSlope * (run.startWearMean + runTotals[run.id]! * run.wearRate);
  if (cell.fuelSlope != null && ctx.fuelRate != null && ctx.fuelRate > 0) {
    if (ctx.refueling) {
      if (j === 0 && ctx.live && ctx.initial?.fuel != null) {
        marginal += cell.fuelSlope * (ctx.initial.fuel - ctx.fuelRate * length);
      } else {
        marginal += cell.fuelSlope * (ctx.reserve + ctx.fuelRate * (length + 1));
      }
    }
  }
  if (j > 0) marginal += serviceMarginal(setup, j, length);
  return marginal;
}

/** Whether two tied stints are interchangeable whichever run comes first. The first run always comes first. */
function sameRunState(setup: PlanSetup, lengths: number[], runTotals: number[], a: number, b: number): boolean {
  const runA = setup.runs[setup.runOfStint[a]!]!;
  const runB = setup.runs[setup.runOfStint[b]!]!;
  if (runA === runB || runA.id === 0) return true;
  const stints = runA.endJ - runA.startJ;
  if (stints !== runB.endJ - runB.startJ || runTotals[runA.id] !== runTotals[runB.id]) return false;
  if (stints === 0) return true;
  const lengthsA = lengths.slice(runA.startJ, runA.endJ + 1).sort((x, y) => x - y);
  const lengthsB = lengths.slice(runB.startJ, runB.endJ + 1).sort((x, y) => x - y);
  return lengthsA.every((length, index) => length === lengthsB[index]);
}

/** Gives every stint its first lap. Returns false when a stint or tyre run cannot hold that many laps. */
function placeFirstLaps(setup: PlanSetup, runTotals: number[]): boolean {
  for (let j = 0; j < setup.seq.length; j++) {
    if (setup.maxStintLaps[j]! < 1) return false;
    const runId = setup.runs[setup.runOfStint[j]!]!.id;
    runTotals[runId] = runTotals[runId]! + 1;
    if (runTotals[runId]! > setup.maxRunLaps[runId]!) return false;
  }
  return true;
}

function canExtendStint(setup: PlanSetup, lengths: number[], runTotals: number[], j: number): boolean {
  if (lengths[j]! >= setup.maxStintLaps[j]!) return false;
  const runId = setup.runs[setup.runOfStint[j]!]!.id;
  return runTotals[runId]! < setup.maxRunLaps[runId]!;
}

/** Negative when stint `j` should take the next lap instead of the earlier `bestJ`; zero when only position separates them. */
function compareNextLap(setup: PlanSetup, lengths: number[], j: number, marginal: number, bestJ: number, bestMarginal: number): number {
  if (bestJ === -1 || marginal < bestMarginal - EPS) return -1;
  if (Math.abs(marginal - bestMarginal) > EPS) return 1;
  return compareSofter(setup.ctx, setup.seq[j]!, setup.seq[bestJ]!) || lengths[j]! - lengths[bestJ]!;
}

/** The stint that takes the next lap at the lowest marginal time, or -1 when no stint can. */
function pickNextLapStint(setup: PlanSetup, lengths: number[], runTotals: number[]): number {
  let bestJ = -1;
  let bestMarginal = Number.POSITIVE_INFINITY;
  let positionDecided = false;
  for (let j = 0; j < lengths.length; j++) {
    if (!canExtendStint(setup, lengths, runTotals, j)) continue;
    const marginal = marginalFor(setup, lengths, runTotals, j);
    if (!Number.isFinite(marginal)) return -1;
    const comparison = compareNextLap(setup, lengths, j, marginal, bestJ, bestMarginal);
    if (comparison < 0) {
      bestJ = j;
      bestMarginal = marginal;
      positionDecided = false;
    } else if (comparison === 0 && !sameRunState(setup, lengths, runTotals, bestJ, j)) {
      positionDecided = true;
    }
  }
  if (positionDecided) setup.positionSensitive = true;
  return bestJ;
}

function greedyLengths(setup: PlanSetup): number[] | null {
  const N = setup.ctx.remainingLaps;
  const s = setup.seq.length;
  if (N < s) return null;
  const lengths = new Array<number>(s).fill(1);
  const runTotals = setup.runs.map(() => 0);
  if (!placeFirstLaps(setup, runTotals)) return null;
  for (let remaining = N - s; remaining > 0; remaining--) {
    const j = pickNextLapStint(setup, lengths, runTotals);
    if (j < 0) return null;
    lengths[j] = lengths[j]! + 1;
    const runId = setup.runs[setup.runOfStint[j]!]!.id;
    runTotals[runId] = runTotals[runId]! + 1;
  }
  return lengths;
}

function chooseRepairFlags(ctx: Context, lengths: number[]): boolean[] {
  const stops = lengths.length - 1;
  const flags = new Array<boolean>(stops).fill(false);
  if (!ctx.damage || ctx.damage.repairSeconds == null || stops <= 0) return flags;
  const remainingAfterFirstStop = ctx.remainingLaps - lengths[0]!;
  if (remainingAfterFirstStop > 0 && remainingAfterFirstStop * ctx.damage.costPerLap > ctx.damage.repairSeconds + EPS) {
    flags[0] = true;
  }
  return flags;
}

/** Adds each stint to its run's total. False when a stint or run is too long, or the stints do not cover the race. */
function fillRunTotals(setup: PlanSetup, lengths: number[], runTotals: number[]): boolean {
  let totalLength = 0;
  for (let j = 0; j < lengths.length; j++) {
    const L = lengths[j]!;
    if (!Number.isInteger(L) || L < 1 || L > setup.maxStintLaps[j]!) return false;
    const runId = setup.runOfStint[j]!;
    runTotals[runId] = runTotals[runId]! + L;
    if (runTotals[runId]! > setup.maxRunLaps[runId]!) return false;
    totalLength += L;
  }
  return totalLength === setup.ctx.remainingLaps;
}

/** Fuel on board summed over the laps of stint `j`. */
function summedFuelLoad(ctx: Context, fuelRate: number, j: number, L: number, lapsBefore: number): number {
  const liveFuel = ctx.live ? ctx.initial?.fuel : null;
  if (!ctx.refueling) {
    const fuelStart = (liveFuel ?? ctx.capacity) - lapsBefore * fuelRate;
    return L * fuelStart - fuelRate * L * (L - 1) / 2;
  }
  if (j === 0 && liveFuel != null) return L * liveFuel - fuelRate * L * (L - 1) / 2;
  return L * ctx.reserve + fuelRate * L * (L + 1) / 2;
}

/** Fills the drive time of each stint and returns their sum, or null when one is not finite. */
function fillDriveTimes(setup: PlanSetup, lengths: number[], driveTimes: number[]): number | null {
  const ctx = setup.ctx;
  const fuelRate = ctx.fuelRate;
  const runUsed = setup.runs.map(() => 0);
  let lapsBefore = 0;
  let totalDrive = 0;
  for (let j = 0; j < lengths.length; j++) {
    const L = lengths[j]!;
    const cell = setup.cells[j]!;
    const run = setup.runs[setup.runOfStint[j]!]!;
    const offsetInRun = runUsed[run.id]!;
    let drive = cell.baseLapSeconds * L;
    drive += run.wearSlope * (
      L * (run.startWearMean + offsetInRun * run.wearRate)
      + run.wearRate * L * (L - 1) / 2
    );
    if (cell.fuelSlope != null && fuelRate != null && fuelRate > 0) {
      drive += cell.fuelSlope * summedFuelLoad(ctx, fuelRate, j, L, lapsBefore);
    }
    if (!Number.isFinite(drive)) return null;
    driveTimes[j] = drive;
    totalDrive += drive;
    runUsed[run.id] = offsetInRun + L;
    lapsBefore += L;
  }
  return totalDrive;
}

const refuelRate = (ctx: Context): number => ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0 ? ctx.fuelRate : 0;

const rechargeRate = (ctx: Context): number => ctx.energyRate != null && ctx.energyRate > 0 ? ctx.energyRate : 0;

/** Places the stints on the race clock with a stop after each but the last. False when a stop has nothing to do. */
function scheduleStints(setup: PlanSetup, repairFlags: boolean[], evaluation: PlanEvaluation): boolean {
  const ctx = setup.ctx;
  const { lengths, driveTimes, stintStart, stintEnd, stopLosses } = evaluation;
  const fuelRate = refuelRate(ctx);
  const energyRate = rechargeRate(ctx);
  const repairSeconds = ctx.damage?.repairSeconds ?? 0;
  let pitSeconds = 0;
  let cursor = 0;
  for (let j = 0; j < lengths.length; j++) {
    stintStart[j] = cursor;
    cursor += driveTimes[j]!;
    stintEnd[j] = cursor;
    if (j === lengths.length - 1) break;
    const nextL = lengths[j + 1]!;
    const service = pitLossForService(ctx, nextL * fuelRate, setup.fresh[j + 1]!, nextL * energyRate, repairFlags[j] ? repairSeconds : 0);
    if (!service.hasService) return false;
    stopLosses[j] = service.loss;
    pitSeconds += service.loss;
    cursor += service.loss;
  }
  evaluation.pitSeconds = pitSeconds;
  return true;
}

function lapsBeforeRepair(lengths: number[], repairFlags: boolean[], remainingLaps: number): number {
  const repairStop = repairFlags.findIndex((flag) => flag);
  if (repairStop < 0) return remainingLaps;
  return lengths.slice(0, repairStop + 1).reduce((sum, value) => sum + value, 0);
}

/** Sets the error margin of stops, pace and tyre age beyond measured laps, and whether all of it was measured. */
function assessMargin(setup: PlanSetup, runTotals: number[], evaluation: PlanEvaluation): void {
  const { ctx, cells } = setup;
  const { lengths } = evaluation;
  let margin = ctx.pitTime.standardError * (lengths.length - 1);
  let measured = ctx.pitTime.source === "measured";
  for (let j = 0; j < lengths.length; j++) {
    const cell = cells[j]!;
    margin += cell.standardError * lengths[j]!;
    if (cell.validLaps < 5 || cell.confidence !== "measured") measured = false;
  }
  for (const run of setup.runs) {
    const totalAge = run.startAge + runTotals[run.id]!;
    const trusted = Math.max(run.measuredAge * 1.2, run.measuredAge + 2);
    const over = Math.max(0, totalAge - Math.floor(trusted + EPS));
    if (over > 0) {
      measured = false;
      margin += run.standardError * over;
    }
  }
  evaluation.marginSeconds = margin;
  evaluation.confidence = measured ? "measured" : "low";
}

function evaluateLengths(setup: PlanSetup, lengths: number[], repairFlags: boolean[]): PlanEvaluation | null {
  const s = setup.seq.length;
  if (lengths.length !== s || repairFlags.length !== s - 1) return null;
  const runTotals = setup.runs.map(() => 0);
  if (!fillRunTotals(setup, lengths, runTotals)) return null;

  const driveTimes: number[] = new Array(s).fill(0);
  const totalDrive = fillDriveTimes(setup, lengths, driveTimes);
  if (totalDrive === null) return null;

  const evaluation: PlanEvaluation = {
    lengths: lengths.slice(),
    driveTimes,
    stintStart: new Array(s).fill(0),
    stintEnd: new Array(s).fill(0),
    stopLosses: new Array(Math.max(0, s - 1)).fill(0),
    totalDrive,
    pitSeconds: 0,
    marginSeconds: 0,
    total: 0,
    confidence: "low",
  };
  if (!scheduleStints(setup, repairFlags, evaluation)) return null;
  assessMargin(setup, runTotals, evaluation);

  const damage = setup.ctx.damage;
  let damageTime = 0;
  if (damage) {
    const damagedLaps = lapsBeforeRepair(lengths, repairFlags, setup.ctx.remainingLaps);
    damageTime = damage.costPerLap * damagedLaps;
    evaluation.marginSeconds += damage.costStandardError * damagedLaps;
  }
  evaluation.total = totalDrive + evaluation.pitSeconds + damageTime;
  return Number.isFinite(evaluation.total) && Number.isFinite(evaluation.marginSeconds) ? evaluation : null;
}

function computeActualConditions(ctx: Context, lengths: number[], evaluation: PlanEvaluation): { wetness: WetnessBucket; source: ConditionsSource }[] {
  const result: { wetness: WetnessBucket; source: ConditionsSource }[] = [];
  let lap = ctx.completedLaps;
  for (let j = 0; j < lengths.length; j++) {
    const startLap = lap + 1;
    const endLap = lap + lengths[j]!;
    result.push(conditionForRange(ctx, startLap, endLap, evaluation.stintStart[j]!, evaluation.stintEnd[j]!));
    lap = endLap;
  }
  return result;
}

function startFuelForStint(ctx: Context, lengths: number[], j: number): number | null {
  if (ctx.fuelRate == null) return null;
  const cumulativeBefore = lengths.slice(0, j).reduce((sum, value) => sum + value, 0);
  if (ctx.fuelRate === 0) {
    if (j === 0 && ctx.live && ctx.initial?.fuel != null) return ctx.initial.fuel;
    return 0;
  }
  if (ctx.refueling) {
    if (j === 0 && ctx.live && ctx.initial?.fuel != null) return ctx.initial.fuel;
    const needed = lengths[j]! * ctx.fuelRate + ctx.reserve;
    return loadableFuel(needed, ctx.fuelUnit, ctx.capacity);
  }
  const initialFuel = ctx.live ? (ctx.initial?.fuel ?? ctx.capacity) : ctx.capacity;
  return Math.max(0, initialFuel - cumulativeBefore * ctx.fuelRate);
}

function makeStints(ctx: Context, setup: PlanSetup, lengths: number[], conditions: WetnessBucket[]): RacePlanStintInput[] {
  const stints: RacePlanStintInput[] = [];
  let lap = ctx.completedLaps;
  for (let j = 0; j < lengths.length; j++) {
    lap += lengths[j]!;
    const compound = setup.seq[j]!;
    const compounds: FourWheels<string | null> = j === 0 && ctx.live && ctx.initial
      ? [...ctx.initial.compounds]
      : [compound, compound, compound, compound];
    const stint: RacePlanStintInput = {
      endLap: lap,
      startFuel: startFuelForStint(ctx, lengths, j),
      compounds,
      sourceSessionId: null,
      sourceStintId: null,
      expectedConditions: conditions[j]!,
    };
    if (j > 0 && !setup.fresh[j]) stint.changeTires = false;
    stints.push(stint);
  }
  return stints;
}

function buildCandidate(ctx: Context, setup: PlanSetup, lengths: number[], repairFlags: boolean[], evaluation: PlanEvaluation, conditions: WetnessBucket[], sources: ConditionsSource[]): Candidate {
  const stints = makeStints(ctx, setup, lengths, conditions);
  const futureStops = lengths.length - 1;
  let raceSeconds: number = evaluation.total;
  let laps = ctx.remainingLaps;
  if (ctx.input.raceLength?.mode === "time") {
    const duration = ctx.input.raceLength.durationSeconds;
    if (evaluation.total > duration + EPS) {
      const averageDriving = ctx.remainingLaps > 0 ? evaluation.totalDrive / ctx.remainingLaps : 0;
      const available = duration - evaluation.pitSeconds;
      if (available <= 0 || averageDriving <= 0) {
        laps = 0;
      } else {
        laps = Math.min(ctx.remainingLaps, Math.max(0, Math.floor(available / averageDriving + EPS)));
      }
      raceSeconds = laps > 0 ? averageDriving * laps + evaluation.pitSeconds : evaluation.total;
    }
  }
  const projection: PlanProjection = {
    raceSeconds,
    laps,
    stops: futureStops,
    pitSeconds: evaluation.pitSeconds,
    marginSeconds: evaluation.marginSeconds,
    confidence: evaluation.confidence,
    basis: "race-time",
  };
  const durability = setup.seq.reduce((sum, compound) => sum + compoundDurability(ctx, compound), 0);
  return {
    key: "",
    futureStops,
    seq: setup.seq.slice(),
    fresh: setup.fresh.slice(),
    conditions: conditions.slice(),
    sources: sources.slice(),
    lengths: lengths.slice(),
    repairFlags: repairFlags.slice(),
    setup,
    evaluation,
    stints,
    projection,
    label: buildLabel(futureStops, setup.seq),
    durability,
  };
}

function compareRawTime(a: Candidate, b: Candidate, timed: boolean): number {
  if (timed) {
    if (a.projection.laps !== b.projection.laps) return b.projection.laps - a.projection.laps;
  }
  const aTime = a.projection.raceSeconds ?? Number.POSITIVE_INFINITY;
  const bTime = b.projection.raceSeconds ?? Number.POSITIVE_INFINITY;
  if (Math.abs(aTime - bTime) > TIME_EPS) return aTime - bTime;
  return 0;
}

function compareOrderingSofter(ctx: Context, a: Candidate, b: Candidate): number {
  const length = Math.min(a.seq.length, b.seq.length);
  for (let j = 0; j < length; j++) {
    const cmp = compareSofter(ctx, a.seq[j]!, b.seq[j]!);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

function compareWithinStrategy(ctx: Context, a: Candidate, b: Candidate, timed: boolean): number {
  const raw = compareRawTime(a, b, timed);
  if (raw !== 0) return raw;
  const ordering = compareOrderingSofter(ctx, a, b);
  if (ordering !== 0) return ordering;
  for (let j = 0; j < Math.max(a.fresh.length, b.fresh.length); j++) {
    if (a.fresh[j] !== b.fresh[j]) return a.fresh[j] ? -1 : 1;
    if (a.lengths[j] !== b.lengths[j]) return (a.lengths[j] ?? 0) - (b.lengths[j] ?? 0);
  }
  return a.label.localeCompare(b.label);
}

function compareAcrossStrategies(ctx: Context, a: Candidate, b: Candidate, timed: boolean): number {
  const raw = compareRawTime(a, b, timed);
  if (raw !== 0) return raw;
  if (Math.abs(a.durability - b.durability) > EPS) return b.durability - a.durability;
  const ordering = compareOrderingSofter(ctx, a, b);
  if (ordering !== 0) return ordering;
  return a.label.localeCompare(b.label);
}

function strategyKey(futureStops: number, seq: CompoundValue[]): string {
  const counts = new Map<string, number>();
  for (const compound of seq) {
    const key = compoundKey(compound);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return `${futureStops}|${[...counts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, count]) => `${key}:${count}`).join(",")}`;
}

function estimateInitialConditions(ctx: Context, stints: number): { wetness: WetnessBucket; source: ConditionsSource }[] {
  const N = ctx.remainingLaps;
  const base = Math.floor(N / stints);
  const extra = N % stints;
  const cellBases = ctx.cells.map((cell) => cell.baseLapSeconds).filter((value) => Number.isFinite(value) && value > 0);
  const averageLap = ctx.baseline?.averageLapSeconds != null && ctx.baseline.averageLapSeconds > 0
    ? ctx.baseline.averageLapSeconds
    : cellBases.length > 0
      ? cellBases.reduce((sum, value) => sum + value, 0) / cellBases.length
      : 90;
  const estimatedPit = ctx.pitTime.laneLossSeconds + ctx.pitTime.serviceBaseSeconds;
  const result: { wetness: WetnessBucket; source: ConditionsSource }[] = [];
  let lap = ctx.completedLaps;
  let cursor = 0;
  for (let j = 0; j < stints; j++) {
    const L = base + (j < extra ? 1 : 0);
    const startSec = cursor;
    const endSec = startSec + L * averageLap;
    result.push(conditionForRange(ctx, lap + 1, lap + L, startSec, endSec));
    lap += L;
    cursor = endSec + (j < stints - 1 ? estimatedPit : 0);
  }
  return result;
}

function computeStopWindows(ctx: Context, setup: PlanSetup, lengths: number[], repairFlags: boolean[], idealEvaluation: PlanEvaluation): { earliest: number; ideal: number; latest: number }[] {
  const stops = lengths.length - 1;
  const windows: { earliest: number; ideal: number; latest: number }[] = [];
  let cumulative = ctx.completedLaps;
  for (let p = 0; p < stops; p++) {
    cumulative += lengths[p]!;
    const idealLap = cumulative;
    const minDelta = -(lengths[p + 1]! - 1);
    const maxDelta = lengths[p]! - 1;
    let earliest = idealLap;
    let latest = idealLap;
    for (let delta = minDelta; delta <= maxDelta; delta++) {
      if (delta === 0) continue;
      const shifted = lengths.slice();
      shifted[p] = shifted[p]! + delta;
      shifted[p + 1] = shifted[p + 1]! - delta;
      const evaluation = evaluateLengths(setup, shifted, repairFlags);
      if (!evaluation) continue;
      if (evaluation.total <= idealEvaluation.total + 1.0 + TIME_EPS) {
        const lap = idealLap + delta;
        if (lap < earliest) earliest = lap;
        if (lap > latest) latest = lap;
      }
    }
    windows.push({ earliest, ideal: idealLap, latest });
  }
  return windows;
}

function evaluateHasDamagedCost(damage: OptimizeRacePlanDamage | DamageState | null | undefined): DamageInfo | null {
  if (!damage || damage.damaged === false) return null;
  if (damage.status === "none" || damage.status === "measuring") return null;
  const costPerLap = damage.costSecondsPerLap;
  if (!finiteRate(costPerLap)) return null;
  const repairSeconds = damage.repairSeconds != null && Number.isFinite(damage.repairSeconds) && damage.repairSeconds >= 0
    ? damage.repairSeconds
    : null;
  const costStandardError = finiteRate(damage.costStandardError) ? damage.costStandardError : 0;
  return { costPerLap, costStandardError, repairSeconds };
}

/** Resolves the driver's starting compound to its recorded spelling so pace cells still match. */
function recordedCompound(seen: ReadonlyMap<string, CompoundValue>, requested: string): CompoundValue {
  const key = evidenceCompoundKey(requested);
  for (const compound of seen.values()) {
    if (evidenceCompoundKey(compound) === key) return compound;
  }
  return requested;
}

/** Games without a native compound channel report "default" in stint evidence and null in lap conditions. */
export function evidenceCompoundKey(compound: string | null): string | null {
  const key = compound?.trim().toLowerCase() ?? null;
  return key === "default" ? null : key;
}

function resolveWearRate(ctx: Omit<Context, "wearRates" | "durability" | "baseMin" | "measuredAge">, compound: CompoundValue, cell?: PaceCell): number {
  const inputAny = ctx.input as unknown as Record<string, unknown>;
  const evidenceAny = ctx.evidence as unknown as Record<string, unknown>;
  const containers: unknown[] = [
    ctx.input.rates,
    ctx.evidence.rates,
    inputAny.wearPerLap,
    evidenceAny.wearPerLap,
    inputAny.wearRates,
    evidenceAny.wearRates,
    inputAny.tireWearRates,
    evidenceAny.tireWearRates,
  ];
  for (const container of containers) {
    if (container == null || typeof container !== "object") continue;
    const record = container as Record<string, unknown>;
    let map: Record<string, number> = record as Record<string, number>;
    for (const key of ["wearPerLap", "wearRates", "wearPerLapRates", "tires", "tyres", "wear"]) {
      const nested = record[key];
      if (nested != null && typeof nested === "object" && !Array.isArray(nested)) {
        map = nested as Record<string, number>;
        break;
      }
    }
    const explicit = rateLookup(map, compound);
    if (explicit !== undefined) return explicit;
  }
  const baseline = ctx.baseline;
  const target = evidenceCompoundKey(compound);
  const matchingValues = (sourceCompounds: readonly (string | null)[], rates: readonly number[]): number[] =>
    [0, 1, 2, 3].filter((wheel) => evidenceCompoundKey(sourceCompounds[wheel] ?? null) === target && finiteRate(rates[wheel])).map((wheel) => rates[wheel]!);
  if (baseline) {
    const own = matchingValues(baseline.compounds, [0, 1, 2, 3].map((wheel) => planningRate(baseline, wheel as 0 | 1 | 2 | 3, ctx.safetyMargin) ?? baseline.tires[wheel]?.value ?? Number.NaN));
    if (own.length > 0) return Math.max(...own);
    for (const stint of baseline.sources ?? []) {
      const values = matchingValues(stint.compounds, [0, 1, 2, 3].map((wheel) => planningRate(stint, wheel as 0 | 1 | 2 | 3, ctx.safetyMargin) ?? stint.tires[wheel]?.value ?? Number.NaN));
      if (values.length > 0) return Math.max(...values);
    }
  }
  const runtimeCell = cell as unknown as { wearPerLap?: number; wearRate?: number; tireWearRate?: number } | undefined;
  if (finiteRate(runtimeCell?.wearPerLap)) return runtimeCell.wearPerLap;
  if (finiteRate(runtimeCell?.wearRate)) return runtimeCell.wearRate;
  if (finiteRate(runtimeCell?.tireWearRate)) return runtimeCell.tireWearRate;
  return 0;
}

function resolveMeasuredAge(
  ctx: Pick<Context, "input" | "evidence">,
  compound: CompoundValue,
  cell: PaceCell,
): number {
  const raw = compound === null
    ? (ctx.input.measuredStintAgeLaps?.["null"] ?? ctx.input.measuredStintAgeLaps?.[""]
      ?? ctx.evidence.measuredStintAgeLaps?.["null"] ?? ctx.evidence.measuredStintAgeLaps?.[""])
    : (ctx.input.measuredStintAgeLaps?.[compound]
      ?? ctx.evidence.measuredStintAgeLaps?.[compound]
      ?? Object.entries(ctx.input.measuredStintAgeLaps ?? {}).find(([key]) => key.toLowerCase() === compound.toLowerCase())?.[1]
      ?? Object.entries(ctx.evidence.measuredStintAgeLaps ?? {}).find(([key]) => key.toLowerCase() === compound.toLowerCase())?.[1]);
  if (finiteRate(raw)) return raw;
  return cell.laps;
}

type PlannedStint = OptimizeRacePlanInput["stints"][number];

/** The rate a caller gave outright, under any of the accepted names. */
function explicitFuelRate(input: OptimizeRacePlanInput, evidence: OptimizeRacePlanEvidence): number | undefined {
  const rates = input.rates ?? evidence.rates;
  const inputAny = input as unknown as Record<string, unknown>;
  const evidenceAny = evidence as unknown as Record<string, unknown>;
  const candidates: unknown[] = [
    rates?.fuelPerLap,
    (rates as unknown as Record<string, unknown> | undefined)?.fuel,
    inputAny.fuelPerLap,
    evidenceAny.fuelPerLap,
    inputAny.fuelRate,
    evidenceAny.fuelRate,
  ];
  return candidates.find(finiteRate);
}

function resolveFuelRate(input: OptimizeRacePlanInput, evidence: OptimizeRacePlanEvidence, baseline: RacePlanBaseline | null, safetyMargin: number): number | null {
  const explicit = explicitFuelRate(input, evidence);
  if (explicit !== undefined) return explicit;
  const expectedUnit = input.fuelUnit === "L" ? "L/lap" : "tankFraction/lap";
  if (!baseline || baseline.fuelUnit !== input.fuelUnit || baseline.fuel.unit !== expectedUnit) return null;
  const planned = planningRate(baseline, "fuel", safetyMargin) ?? baseline.fuel.value;
  return finiteRate(planned) ? planned : null;
}

function explicitEnergyRate(input: OptimizeRacePlanInput, evidence: OptimizeRacePlanEvidence): number | undefined {
  const rates = input.rates ?? evidence.rates;
  const candidates: unknown[] = [
    rates?.energyPerLap,
    (input as unknown as Record<string, unknown>).energyPerLap,
    (evidence as unknown as Record<string, unknown>).energyPerLap,
  ];
  return candidates.find(finiteRate);
}

function resolveEnergyRate(input: OptimizeRacePlanInput, evidence: OptimizeRacePlanEvidence, baseline: RacePlanBaseline | null, safetyMargin: number): number | null {
  if (input.gameId !== "lmu") return null;
  const explicit = explicitEnergyRate(input, evidence);
  if (explicit !== undefined) return explicit;
  if (baseline?.gameId !== "lmu" || baseline.virtualEnergy?.unit !== "energyFraction/lap") return null;
  const planned = planningRate(baseline, "energy", safetyMargin) ?? baseline.virtualEnergy.value;
  return finiteRate(planned) ? planned : null;
}

function driverSegmentsFrom(stints: readonly PlannedStint[]): DriverSegment[] {
  const segments: DriverSegment[] = [];
  let previousEnd = 0;
  for (const stint of stints) {
    if (stint.expectedConditions != null) {
      segments.push({ startLap: previousEnd + 1, endLap: stint.endLap, wetness: stint.expectedConditions });
    }
    previousEnd = stint.endLap;
  }
  return segments;
}

/** Each sample holds until the next one; the last holds to the flag. */
function forecastIntervalsFrom(forecast: readonly ForecastSample[] | null | undefined): ForecastInterval[] {
  if (!forecast) return [];
  const sorted = forecast
    .filter((sample) => Number.isFinite(sample.minutesFromNow) && sample.minutesFromNow >= 0)
    .sort((a, b) => a.minutesFromNow - b.minutesFromNow);
  return sorted.map((sample, index) => {
    const next = sorted[index + 1];
    return {
      t0: sample.minutesFromNow * 60,
      t1: next ? next.minutesFromNow * 60 : Number.POSITIVE_INFINITY,
      wetness: sample.wetness,
    };
  });
}

function fillCompoundStats(ctx: Context, seenCompounds: ReadonlyMap<string, CompoundValue>): void {
  for (const [key, compound] of seenCompounds) {
    const cells = ctx.cells.filter((cell) => compoundKey(cell.compound) === key);
    const rate = resolveWearRate(ctx, compound, cells[0]);
    ctx.wearRates.set(key, rate);
    const cliff = ctx.thresholds(compound ?? "default")?.cliffPct;
    const maxWear = Number.isFinite(cliff) ? Math.max(0, 1 - cliff / 100) : 0;
    ctx.durability.set(key, rate > 0 ? maxWear / rate : 1e9);
    ctx.baseMin.set(key, Math.min(...cells.map((cell) => cell.baseLapSeconds).filter((value) => Number.isFinite(value))));
    ctx.measuredAge.set(key, resolveMeasuredAge(ctx, compound, cells[0]!));
  }
}

function finiteWheelValues(values: FourWheels<number | null> | undefined): number[] {
  return values ? values.filter((value): value is number => value != null && Number.isFinite(value)) : [];
}

function plannedLapsInStint(stints: readonly PlannedStint[], completedLaps: number): number {
  const index = stints.findIndex((stint) => stint.endLap >= completedLaps);
  return Math.max(0, completedLaps - (stints[index - 1]?.endLap ?? 0));
}

function currentFuel(ctx: Context, reported: number | null | undefined, stint: PlannedStint | undefined, lapsInStint: number): number | null {
  if (reported != null && Number.isFinite(reported) && reported >= 0) return reported;
  if (ctx.fuelRate == null || ctx.fuelRate <= 0) return null;
  if (!ctx.refueling) return Math.max(0, ctx.capacity - ctx.completedLaps * ctx.fuelRate);
  return stint?.startFuel != null ? Math.max(0, stint.startFuel - lapsInStint * ctx.fuelRate) : null;
}

/** Compounds the car runs, else those the plan has for this lap. */
function currentCompounds(ctx: Context, state: OptimizeRacePlanState | null | undefined, stint: PlannedStint | undefined): FourWheels<string | null> {
  const known = state?.compounds ?? state?.fittedCompounds ?? (stint ?? ctx.baseline)?.compounds;
  return known ? [...known] : [null, null, null, null];
}

/** The shared compound, else the first known one. */
function mainCompound(compounds: FourWheels<string | null>): CompoundValue {
  if (compounds.every((compound) => compound === compounds[0])) return compounds[0];
  return compounds.find((compound) => compound !== null) ?? null;
}

/** The car as reported, with the plan filling in whatever the state leaves out. */
function currentRaceState(ctx: Context, state: OptimizeRacePlanState | null | undefined): InitialRaceState {
  const { stints } = ctx.input;
  const nextLap = Math.min(ctx.totalLaps, ctx.completedLaps + 1);
  const stint = stints.find((candidate) => candidate.endLap >= nextLap);
  const compounds = currentCompounds(ctx, state, stint);
  const compound = mainCompound(compounds);
  const lapsInStint = plannedLapsInStint(stints, ctx.completedLaps);
  const estimatedWear = Math.min(1, lapsInStint * (ctx.wearRates.get(compoundKey(compound)) ?? 0));
  const wear = finiteWheelValues(state?.wear);
  const ages = finiteWheelValues(state?.tyreAgeLaps);
  return {
    compound,
    compounds,
    wearMean: wear.length > 0 ? wear.reduce((sum, value) => sum + value, 0) / wear.length : estimatedWear,
    wearMax: wear.length > 0 ? Math.max(...wear) : estimatedWear,
    tyreAge: ages.length > 0 ? Math.max(...ages) : lapsInStint,
    fuel: currentFuel(ctx, state?.fuel, stint, lapsInStint),
  };
}

function assertFuelLastsRace(ctx: Context): void {
  if (ctx.refueling || ctx.fuelRate == null || ctx.fuelRate <= 0) return;
  const available = ctx.initial?.fuel ?? ctx.capacity;
  if (available - ctx.reserve < ctx.remainingLaps * ctx.fuelRate - EPS) {
    throw optimizeFailure("no-feasible-plan", "Race cannot finish without refuelling: fuel capacity is insufficient", null, "fuel");
  }
}

function completedLapCount(totalLaps: number, fromLap: number | undefined, state: OptimizeRacePlanState | null | undefined): number {
  const raw = fromLap ?? state?.lap ?? state?.completedLaps ?? 0;
  return Number.isFinite(raw) ? Math.min(totalLaps, Math.max(0, Math.floor(raw))) : 0;
}

function resolveBaseline(input: OptimizeRacePlanInput, evidence: OptimizeRacePlanEvidence): RacePlanBaseline | null {
  const stintBaseline = input.stints
    .map((stint) => (stint as { baseline?: RacePlanBaseline | null }).baseline ?? null)
    .find((value): value is RacePlanBaseline => value != null) ?? null;
  return input.baseline ?? evidence.baseline ?? stintBaseline;
}

function fuelCapacityOf(input: OptimizeRacePlanInput): number {
  return input.generation?.fuelCapacity ?? (input.fuelUnit === "tankFraction" ? 1 : Number.POSITIVE_INFINITY);
}

function reservesOf(input: OptimizeRacePlanInput): Pick<Context, "reserve" | "energyReserveFraction" | "safetyMargin"> {
  const generation = input.generation;
  return {
    reserve: generation?.fuelReserve ?? 0,
    energyReserveFraction: generation?.energyReserveFraction ?? 0,
    safetyMargin: generation?.safetyMarginFraction ?? 0,
  };
}

function conditionOfWeather(weather: OptimizeRacePlanInput["weather"]): WetnessBucket {
  return weather === "dry" || weather === "wet" ? weather : "unknown";
}

function stopsAlreadyMade(state: OptimizeRacePlanState | null | undefined): number {
  return Math.max(0, Math.floor(state?.stopsMade ?? 0));
}

/** Fuel and energy a plan is priced with, for callers that cost a plan the optimizer did not make. */
export function planServiceRates(input: OptimizeRacePlanInput, evidence: OptimizeRacePlanEvidence): { fuelPerLap: number | null; energyPerLap: number | null; fuelReserve: number } {
  const baseline = resolveBaseline(input, evidence);
  const { reserve, safetyMargin } = reservesOf(input);
  return {
    fuelPerLap: resolveFuelRate(input, evidence, baseline, safetyMargin),
    energyPerLap: resolveEnergyRate(input, evidence, baseline, safetyMargin),
    fuelReserve: reserve,
  };
}

function buildContext(input: OptimizeRacePlanInput, evidence: OptimizeRacePlanEvidence, thresholds: (compound: string) => TireThresholds, forecast: readonly ForecastSample[] | null | undefined, fromLap: number | undefined, state: OptimizeRacePlanState | null | undefined): Context {
  if (!Number.isInteger(input.totalLaps) || input.totalLaps < 1) {
    throw optimizeFailure("no-feasible-plan", "Race distance is invalid");
  }
  const completedLaps = completedLapCount(input.totalLaps, fromLap, state);
  const live = completedLaps > 0 || state != null;
  const baseline = resolveBaseline(input, evidence);
  const { reserve, energyReserveFraction, safetyMargin } = reservesOf(input);

  const ctx: Context = {
    input,
    evidence,
    baseline,
    gameId: input.gameId,
    totalLaps: input.totalLaps,
    completedLaps,
    remainingLaps: input.totalLaps - completedLaps,
    live,
    stopsMade: stopsAlreadyMade(state),
    fuelUnit: input.fuelUnit,
    capacity: fuelCapacityOf(input),
    reserve,
    energyReserveFraction,
    safetyMargin,
    fuelRate: resolveFuelRate(input, evidence, baseline, safetyMargin),
    energyRate: resolveEnergyRate(input, evidence, baseline, safetyMargin),
    refueling: supportsRaceRefueling(input.gameId),
    pitTime: evidence.pitTime,
    thresholds,
    cells: evidence.cells,
    cellsByCondition: new Map(),
    wearRates: new Map(),
    durability: new Map(),
    baseMin: new Map(),
    measuredAge: new Map(),
    driverSegments: driverSegmentsFrom(input.stints),
    defaultCondition: conditionOfWeather(input.weather),
    forecast: forecastIntervalsFrom(forecast),
    initial: null,
    startingCompound: undefined,
    damage: evaluateHasDamagedCost(state?.damage),
  };

  const seenCompounds = new Map<string, CompoundValue>(evidence.cells.map((cell) => [compoundKey(cell.compound), cell.compound]));
  fillCompoundStats(ctx, seenCompounds);
  if (live) ctx.initial = currentRaceState(ctx, state);
  else if (input.startingCompound != null) ctx.startingCompound = recordedCompound(seenCompounds, input.startingCompound);
  assertFuelLastsRace(ctx);
  return ctx;
}

function requiredRaceConditions(ctx: Context): Set<WetnessBucket> {
  const conditions = new Set<WetnessBucket>();
  const driverByLap = new Array<WetnessBucket | null>(ctx.totalLaps + 1).fill(null);
  for (const segment of ctx.driverSegments) {
    for (let lap = Math.max(ctx.completedLaps + 1, segment.startLap); lap <= segment.endLap; lap++) driverByLap[lap] = segment.wetness;
  }
  const estimateLap = ctx.baseline?.averageLapSeconds != null && ctx.baseline.averageLapSeconds > 0 ? ctx.baseline.averageLapSeconds : 90;
  for (let lap = ctx.completedLaps + 1; lap <= ctx.totalLaps; lap++) {
    const driver = driverByLap[lap];
    if (driver != null) {
      conditions.add(driver);
      continue;
    }
    const startSec = (lap - ctx.completedLaps - 1) * estimateLap;
    const endSec = (lap - ctx.completedLaps) * estimateLap;
    conditions.add(conditionForRange(ctx, lap, lap, startSec, endSec).wetness);
  }
  if (conditions.size === 0) conditions.add(ctx.defaultCondition);
  return conditions;
}

function hasAnyCandidate(ctx: Context): boolean {
  const conditions = requiredRaceConditions(ctx);
  const compounds = new Map<string, CompoundValue>();
  for (const cell of ctx.cells) compounds.set(compoundKey(cell.compound), cell.compound);
  const list = [...compounds.values()];
  for (const condition of conditions) {
    const viable = list.some((compound) => compoundFeasibleForWetness(ctx.gameId, compound, condition)
      && findCell(ctx, compound, condition) != null);
    if (!viable) return false;
  }
  return list.length > 0;
}

function physicalMinFutureStops(ctx: Context): { stops: number; constraint: RacePlanOptimizeConstraint } {
  const N = ctx.remainingLaps;
  if (N <= 0) return { stops: 0, constraint: "laps" };
  const fuelCapLaps = (() => {
    if (!ctx.refueling) return N;
    if (ctx.fuelRate == null || ctx.fuelRate <= 0) return N;
    if (ctx.capacity === Number.POSITIVE_INFINITY) return N;
    return wholeLaps((ctx.capacity - ctx.reserve) / ctx.fuelRate);
  })();
  const energyCapLaps = ctx.energyRate != null && ctx.energyRate > 0
    ? wholeLaps((1 - ctx.energyReserveFraction) / ctx.energyRate)
    : N;

  let bestMax = 0;
  let bestConstraint: RacePlanOptimizeConstraint = "tyres";
  const conditions = requiredRaceConditions(ctx);
  for (const compound of new Map(ctx.cells.map((cell) => [compoundKey(cell.compound), cell.compound])).values()) {
    let allowed = false;
    for (const condition of conditions) {
      if (compoundFeasibleForWetness(ctx.gameId, compound, condition) && findCell(ctx, compound, condition) != null) {
        allowed = true;
        break;
      }
    }
    if (!allowed) continue;
    const rate = ctx.wearRates.get(compoundKey(compound)) ?? 0;
    const cliff = ctx.thresholds(compound ?? "default")?.cliffPct;
    const maxWear = Number.isFinite(cliff) ? 1 - cliff / 100 : 0;
    const tireCap = rate > 0 ? wholeLaps(maxWear / rate) : N;
    const cap = Math.min(fuelCapLaps, energyCapLaps, tireCap);
    if (cap > bestMax) {
      bestMax = cap;
      bestConstraint = cap === fuelCapLaps ? "fuel" : cap === energyCapLaps ? "energy" : "tyres";
    }
  }
  if (bestMax < 1) return { stops: N, constraint: bestConstraint };
  let firstMax = bestMax;
  if (ctx.live && ctx.initial) {
    const currentRate = ctx.wearRates.get(compoundKey(ctx.initial.compound)) ?? 0;
    const cliff = ctx.thresholds(ctx.initial.compound ?? "default")?.cliffPct;
    const maxWear = Number.isFinite(cliff) ? 1 - cliff / 100 : 0;
    const tireRemaining = currentRate > 0 ? wholeLaps(Math.max(0, maxWear - ctx.initial.wearMax) / currentRate) : N;
    let fuelRemaining = N;
    if (ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0) {
      fuelRemaining = ctx.initial.fuel != null ? wholeLaps((ctx.initial.fuel - ctx.reserve) / ctx.fuelRate) : fuelCapLaps;
    }
    firstMax = Math.min(N, fuelRemaining, energyCapLaps, tireRemaining);
  }
  if (firstMax < 1) {
    if (ctx.live) {
      firstMax = 0;
    } else {
      const fuelBinding = ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0 && fuelCapLaps < 1;
      const constraint: RacePlanOptimizeConstraint = fuelBinding ? "fuel" : energyCapLaps < 1 ? "energy" : "tyres";
      return { stops: N, constraint };
    }
  }
  const remainingAfterFirst = ctx.live ? Math.max(0, N - firstMax) : N;
  const firstStops = ctx.live ? 1 : 0;
  const furtherStints = remainingAfterFirst <= 0 ? 0 : Math.ceil(remainingAfterFirst / bestMax);
  const stints = ctx.live ? firstStops + furtherStints : furtherStints;
  const stops = Math.max(0, stints - 1);
  const binding = bestConstraint;
  return { stops, constraint: binding };
}

function blockHasService(ctx: Context, fresh: boolean, length: number): boolean {
  const fuelAdded = ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0 ? length * ctx.fuelRate : 0;
  const energyAdded = ctx.energyRate != null && ctx.energyRate > 0 ? length * ctx.energyRate : 0;
  const tyresChanged = fresh;
  return fuelAdded > 0 || tyresChanged || energyAdded > 0;
}

/** Every wetness `conditionForRange` can return for the remaining laps; may include unreachable ones. */
function reachableWetness(ctx: Context): WetnessBucket[] {
  const reachable = new Set<WetnessBucket>();
  let coveredLaps = 0;
  for (const segment of ctx.driverSegments) {
    const start = Math.max(segment.startLap, ctx.completedLaps + 1);
    const end = Math.min(segment.endLap, ctx.totalLaps);
    if (end < start) continue;
    reachable.add(segment.wetness);
    coveredLaps += end - start + 1;
  }
  if (coveredLaps >= ctx.remainingLaps) return [...reachable];
  for (const sample of ctx.forecast) reachable.add(sample.wetness);
  if (!(ctx.forecast.length > 0 && ctx.forecast[0]!.t0 <= 0)) reachable.add(ctx.defaultCondition);
  return [...reachable];
}

interface RunOrdering {
  /** Usable compounds in the order that minimises race time for any set of later runs, softest first on a tie. */
  compounds: CompoundValue[];
  /** Equal marginals may be taken in any order without changing the total. */
  convex: boolean;
}

/**
 * With one cell per compound, a plan's time depends only on its first run and the set of later runs. The exception is
 * fuel burn without refuelling, where laps on the largest fuel slope belong last. Returns null when that does not hold.
 */
function fixedRunOrdering(ctx: Context, compounds: readonly CompoundValue[]): RunOrdering | null {
  const reachable = reachableWetness(ctx);
  const burnRate = !ctx.refueling && ctx.fuelRate != null ? ctx.fuelRate : 0;
  const usable: CompoundBurn[] = [];
  let convex = serviceTimesNeverFall(ctx);
  for (const compound of compounds) {
    const cell = sharedCell(ctx, compound, reachable);
    if (cell === undefined) return null;
    if (!cell) continue;
    convex &&= marginalsNeverFall(ctx, cell);
    usable.push({ compound, burn: (cell.fuelSlope ?? 0) * burnRate });
  }
  usable.sort((a, b) => a.burn - b.burn || compareSofter(ctx, a.compound, b.compound));
  return burnsAreDistinct(usable) ? { compounds: usable.map((entry) => entry.compound), convex } : null;
}

interface CompoundBurn {
  compound: CompoundValue;
  burn: number;
}

/** The cell a compound uses in every reachable wetness, null when it is never usable, undefined when it varies. */
function sharedCell(ctx: Context, compound: CompoundValue, reachable: readonly WetnessBucket[]): PaceCell | null | undefined {
  const cellIn = (wetness: WetnessBucket) => compoundFeasibleForWetness(ctx.gameId, compound, wetness) ? findCell(ctx, compound, wetness) : null;
  const cell = cellIn(reachable[0]!);
  return reachable.some((wetness) => cellIn(wetness) !== cell) ? undefined : cell;
}

function serviceTimesNeverFall({ pitTime }: Context): boolean {
  return pitTime.fuelSecondsPerUnit >= 0 && pitTime.tyreChangeSeconds >= 0 && pitTime.energySecondsPerFraction >= 0;
}

function marginalsNeverFall(ctx: Context, cell: PaceCell): boolean {
  return !((cell.wearSlope ?? 0) < 0 || (ctx.refueling && (cell.fuelSlope ?? 0) < 0));
}

/** Whether sorted burns are each equal to or clearly apart from the one before. */
function burnsAreDistinct(sorted: readonly CompoundBurn[]): boolean {
  for (let index = 1; index < sorted.length; index++) {
    const gap = sorted[index]!.burn - sorted[index - 1]!.burn;
    if (gap !== 0 && !(gap > MIN_BURN_GAP)) return false;
  }
  return true;
}

interface StintCondition {
  wetness: WetnessBucket;
  source: ConditionsSource;
}

function sequenceRunsInConditions(ctx: Context, seq: readonly CompoundValue[], conditions: readonly StintCondition[]): boolean {
  for (let j = 0; j < seq.length; j++) {
    const { wetness } = conditions[j]!;
    if (!compoundFeasibleForWetness(ctx.gameId, seq[j]!, wetness) || findCell(ctx, seq[j]!, wetness) == null) return false;
  }
  return true;
}

function possibleWetness(ctx: Context): WetnessBucket[] {
  const wetness = new Set<WetnessBucket>([ctx.defaultCondition]);
  for (const segment of ctx.driverSegments) wetness.add(segment.wetness);
  for (const sample of ctx.forecast) wetness.add(sample.wetness);
  return [...wetness];
}

/** Compounds allowed in any of the given conditions, softest first. */
function usableCompounds(ctx: Context, wetnesses: readonly WetnessBucket[]): CompoundValue[] {
  const seen = new Map<string, CompoundValue>();
  for (const wetness of wetnesses) {
    for (const compound of allowedCompounds(ctx, wetness)) {
      const key = compoundKey(compound);
      if (!seen.has(key)) seen.set(key, compound);
    }
  }
  return [...seen.values()].sort((a, b) => compareSofter(ctx, a, b));
}

/** Compounds a plan may start on; empty when a fixed starting compound cannot run or nothing is usable. */
function startingCompounds(ctx: Context, wetnesses: readonly WetnessBucket[], usable: CompoundValue[]): CompoundValue[] {
  const fixedStart = ctx.live && ctx.initial ? ctx.initial.compound : ctx.startingCompound;
  if (fixedStart === undefined || usable.length === 0) return usable;
  const feasible = wetnesses.some((wetness) => compoundFeasibleForWetness(ctx.gameId, fixedStart, wetness)
    && findCell(ctx, fixedStart, wetness) != null);
  return feasible ? [fixedStart] : [];
}

/** Whether stints can be reordered freely without changing the race time. */
function isStintOrderIrrelevant(ctx: Context, wetnessCount: number, initialConditions: readonly StintCondition[]): boolean {
  const uniformCondition = initialConditions.every((condition) => condition.wetness === initialConditions[0]!.wetness);
  return !ctx.live && uniformCondition && wetnessCount <= 1 && ctx.damage == null
    && ctx.pitTime.fuelSecondsPerUnit <= EPS && ctx.pitTime.tyreChangeSeconds <= EPS;
}

type SequenceVisitor = (seq: CompoundValue[], fresh: boolean[]) => void;

/** Visits each set of `size` compounds once, on fresh tyres every stint. */
function visitCompoundSets(ordered: readonly CompoundValue[], size: number, visit: SequenceVisitor): void {
  const chosen: CompoundValue[] = [];
  const generate = (start: number) => {
    if (chosen.length === size) {
      visit(chosen.slice(), new Array<boolean>(size).fill(true));
      return;
    }
    for (let index = start; index < ordered.length; index++) {
      chosen.push(ordered[index]!);
      generate(index);
      chosen.pop();
    }
  };
  generate(0);
}

/** Visits every compound order of `size` stints from the given starts, with and without keeping tyres where `canKeep` allows. */
function visitCompoundOrders(
  starts: readonly CompoundValue[],
  usable: readonly CompoundValue[],
  size: number,
  canKeep: (compound: CompoundValue) => boolean,
  visit: SequenceVisitor,
): void {
  const seq: CompoundValue[] = [];
  const fresh: boolean[] = [];
  const extendWith = (compound: CompoundValue, isFresh: boolean) => {
    seq.push(compound);
    fresh.push(isFresh);
    extend();
    seq.pop();
    fresh.pop();
  };
  const extend = () => {
    if (seq.length === size) {
      visit(seq.slice(), fresh.slice());
      return;
    }
    const previous = seq[seq.length - 1]!;
    for (const compound of usable) {
      extendWith(compound, true);
      if (compoundKey(compound) === compoundKey(previous) && canKeep(compound)) extendWith(compound, false);
    }
  };
  for (const first of starts) extendWith(first, true);
}

interface RaceSearch {
  ctx: Context;
  minTotal: number;
  timed: boolean;
  bestByStrategy: Map<string, Candidate>;
  bestByStopCount: Map<number, Candidate>;
}

function commitCandidate(search: RaceSearch, candidate: Candidate): void {
  const { ctx, timed, bestByStrategy, bestByStopCount } = search;
  const key = strategyKey(candidate.futureStops, candidate.seq);
  candidate.key = key;
  const existing = bestByStrategy.get(key);
  if (!existing || compareWithinStrategy(ctx, candidate, existing, timed) < 0) {
    bestByStrategy.set(key, candidate);
  }
  const stopBest = bestByStopCount.get(candidate.futureStops);
  if (!stopBest || compareAcrossStrategies(ctx, candidate, stopBest, timed) < 0) {
    bestByStopCount.set(candidate.futureStops, candidate);
  }
}

/** Plans a compound sequence, replanning until the conditions it meets match the ones it was planned for. */
function evaluateSequence(search: RaceSearch, seq: CompoundValue[], fresh: boolean[], initialConditions: StintCondition[]): Candidate | null {
  const ctx = search.ctx;
  if (!meetsF1TwoCompoundRule(ctx.gameId, search.minTotal, seq.map((compound) => ({ compounds: [compound, compound, compound, compound] as FourWheels<string | null> })))) return null;
  let conditions = initialConditions.map((condition) => condition.wetness);
  for (let iteration = 0; iteration < 3; iteration++) {
    const setup = buildSetup(ctx, seq, fresh, conditions);
    if (!setup) return null;
    const lengths = greedyLengths(setup);
    if (!lengths) return null;
    const repairFlags = chooseRepairFlags(ctx, lengths);
    const evaluation = evaluateLengths(setup, lengths, repairFlags);
    if (!evaluation) return null;
    const actual = computeActualConditions(ctx, lengths, evaluation);
    if (!sequenceRunsInConditions(ctx, seq, actual)) return null;
    const evaluatedConditions = conditions;
    if (!actual.some((condition, j) => condition.wetness !== evaluatedConditions[j])) {
      return buildCandidate(ctx, setup, lengths, repairFlags, evaluation, conditions, actual.map((condition) => condition.source));
    }
    conditions = actual.map((condition) => condition.wetness);
  }
  return null;
}

function processSequence(search: RaceSearch, seq: CompoundValue[], fresh: boolean[], initialConditions: StintCondition[]): void {
  const candidate = evaluateSequence(search, seq, fresh, initialConditions);
  if (candidate) commitCandidate(search, candidate);
}

/** Commits every order of the later runs that keeps the compound sequence, so ties resolve as in a full search. */
function commitRunOrders(search: RaceSearch, candidate: Candidate, initialConditions: StintCondition[]): void {
  const [firstRun, ...laterRuns] = candidate.setup.runs.map((run) => ({ key: compoundKey(run.compound), stints: run.endJ - run.startJ + 1 }));
  const arrange = (remaining: { key: string; stints: number }[], fresh: boolean[]) => {
    if (remaining.length === 0) {
      processSequence(search, candidate.seq, fresh, initialConditions);
      return;
    }
    const tried = new Set<number>();
    for (let index = 0; index < remaining.length && remaining[index]!.key === remaining[0]!.key; index++) {
      const { stints } = remaining[index]!;
      if (tried.has(stints)) continue;
      tried.add(stints);
      arrange(remaining.filter((_, other) => other !== index), [...fresh, true, ...new Array<boolean>(stints - 1).fill(false)]);
    }
  };
  arrange(laterRuns, [true, ...new Array<boolean>(firstRun!.stints - 1).fill(false)]);
}

interface RunSetSearch {
  search: RaceSearch;
  ordering: RunOrdering;
  stintCount: number;
  longestRun: number;
  initialConditions: StintCondition[];
  seq: CompoundValue[];
  fresh: boolean[];
  bestByKey: Map<string, Candidate[]>;
}

/** Keeps the current run set when it is best or tied. False when run order could change its time. */
function offerRunSet(sets: RunSetSearch): boolean {
  const { search, bestByKey } = sets;
  const candidate = evaluateSequence(search, sets.seq.slice(), sets.fresh.slice(), sets.initialConditions);
  if (!candidate) return true;
  if (!sets.ordering.convex && candidate.setup.positionSensitive) return false;
  const key = strategyKey(candidate.futureStops, candidate.seq);
  const tied = bestByKey.get(key);
  const comparison = tied ? compareRawTime(candidate, tied[0]!, search.timed) || compareOrderingSofter(search.ctx, candidate, tied[0]!) : -1;
  if (comparison < 0) bestByKey.set(key, [candidate]);
  else if (comparison === 0) tied!.push(candidate);
  return true;
}

/** Adds one run of `compound`, then every set of later runs from `compoundIndex` on. False when the search must be abandoned. */
function searchWithRun(sets: RunSetSearch, compound: CompoundValue, stints: number, compoundIndex: number, longest: number): boolean {
  const { seq, fresh } = sets;
  for (let index = 0; index < stints; index++) {
    seq.push(compound);
    fresh.push(index === 0);
  }
  const complete = searchLaterRuns(sets, compoundIndex, longest);
  seq.length -= stints;
  fresh.length -= stints;
  return complete;
}

function searchLaterRuns(sets: RunSetSearch, compoundIndex: number, longest: number): boolean {
  const { compounds } = sets.ordering;
  const openStints = sets.stintCount - sets.seq.length;
  if (openStints === 0) return offerRunSet(sets);
  for (let index = compoundIndex; index < compounds.length; index++) {
    for (let stints = Math.min(openStints, index === compoundIndex ? longest : sets.longestRun); stints >= 1; stints--) {
      if (!searchWithRun(sets, compounds[index]!, stints, index, stints)) return false;
    }
  }
  return true;
}

/** Searches one arrangement per set of runs. Returns false, committing nothing, when run order could change the time. */
function searchRunSets(
  search: RaceSearch,
  ordering: RunOrdering,
  starts: CompoundValue[],
  stintCount: number,
  longestRun: number,
  initialConditions: StintCondition[],
): boolean {
  const bestByKey = new Map<string, Candidate[]>();
  const sets: RunSetSearch = { search, ordering, stintCount, longestRun, initialConditions, seq: [], fresh: [], bestByKey };
  for (const start of starts) {
    for (let stints = Math.min(stintCount, longestRun); stints >= 1; stints--) {
      if (!searchWithRun(sets, start, stints, 0, longestRun)) return false;
    }
  }
  for (const tied of bestByKey.values()) {
    for (const candidate of tied) commitRunOrders(search, candidate, initialConditions);
  }
  return true;
}

/** Commits the best plans with exactly this many further stops, using the cheapest search that finds them. */
function searchStopCount(search: RaceSearch, futureStops: number): void {
  const ctx = search.ctx;
  const s = futureStops + 1;
  if (s > ctx.remainingLaps) return;
  const initialConditions = estimateInitialConditions(ctx, s);
  const wetnesses = possibleWetness(ctx);
  const usable = usableCompounds(ctx, wetnesses);
  const starts = startingCompounds(ctx, wetnesses, usable);
  if (starts.length === 0) return;
  const visit: SequenceVisitor = (seq, fresh) => processSequence(search, seq, fresh, initialConditions);

  if (isStintOrderIrrelevant(ctx, wetnesses.length, initialConditions)) {
    visitCompoundSets(starts.slice().sort((a, b) => compareSofter(ctx, a, b)), s, visit);
    return;
  }

  const canKeepTyres = ctx.pitTime.tyreChangeSeconds > EPS && blockHasService(ctx, false, 1);
  const ordering = fixedRunOrdering(ctx, usable);
  if (ordering) {
    const usableStarts = starts.filter((start) => ordering.compounds.some((compound) => compoundKey(compound) === compoundKey(start)));
    if (searchRunSets(search, ordering, usableStarts, s, canKeepTyres ? s : 1, initialConditions)) return;
  }

  const canKeep = (compound: CompoundValue) => canKeepTyres
    && wetnesses.some((wetness) => compoundFeasibleForWetness(ctx.gameId, compound, wetness));
  visitCompoundOrders(starts, usable, s, canKeep, visit);
}

function assertStopLimits(minTotal: number, maxTotal: number | null): void {
  if (!Number.isInteger(minTotal) || minTotal < 0 || (maxTotal != null && (!Number.isInteger(maxTotal) || maxTotal < 0))) {
    throw optimizeFailure("invalid-pit-stop-limits", "Pit stop limits must be non-negative integers", "minPitStops");
  }
  if (maxTotal != null && minTotal > maxTotal) {
    throw optimizeFailure("invalid-pit-stop-limits", "Minimum pit stops cannot exceed maximum pit stops", "minPitStops");
  }
}

const pluralStops = (count: number): string => `${count} stop${count === 1 ? "" : "s"}`;

interface StopRange {
  min: number;
  max: number;
}

/** Further stops the limits allow. A live race that cannot meet the maximum takes the fewest stops it can. */
function allowedFutureStops(ctx: Context, minTotal: number, maxTotal: number | null, physical: ReturnType<typeof physicalMinFutureStops>): StopRange {
  const requiredByMin = Math.max(0, minTotal - ctx.stopsMade);
  const min = Math.max(requiredByMin, physical.stops);
  if (maxTotal == null) return { min, max: ctx.remainingLaps - 1 };
  const allowed = maxTotal - ctx.stopsMade;
  if (physical.stops <= allowed) return { min, max: allowed };
  if (!ctx.live) {
    throw optimizeFailure(
      "limit-cannot-be-met",
      `Race cannot finish within maxPitStops=${maxTotal}: ${physical.constraint} requires at least ${pluralStops(physical.stops)}`,
      "maxPitStops",
      physical.constraint,
    );
  }
  return { min: ctx.stopsMade > maxTotal ? physical.stops : min, max: physical.stops };
}

function assertStopRangeFits(ctx: Context, range: StopRange, minTotal: number, maxTotal: number | null): void {
  if (range.min > range.max) {
    throw optimizeFailure(
      "limit-cannot-be-met",
      `Race cannot finish within maxPitStops=${maxTotal}: minimum ${range.min} further stops cannot fit`,
      maxTotal != null && range.min > maxTotal - ctx.stopsMade ? "maxPitStops" : "minPitStops",
      "stints",
    );
  }
  const mostStops = ctx.remainingLaps - 1;
  if (range.min > mostStops) {
    throw optimizeFailure(
      "limit-cannot-be-met",
      `Race cannot schedule minPitStops=${minTotal}: only ${pluralStops(mostStops)} fit in the remaining distance`,
      "minPitStops",
      "laps",
    );
  }
}

const candidateSeconds = (candidate: Candidate): number => candidate.projection.raceSeconds ?? Number.POSITIVE_INFINITY;

const largerMargin = (a: Candidate, b: Candidate): number => Math.max(a.projection.marginSeconds, b.projection.marginSeconds);

/** The fastest plan, unless it is a low-confidence guess no more than the margin faster than a measured plan. */
function preferMeasured(fastestFirst: readonly Candidate[], timed: boolean): Candidate {
  const fastest = fastestFirst[0]!;
  if (fastest.projection.confidence !== "low") return fastest;
  const measured = fastestFirst.find((candidate) => candidate.projection.confidence === "measured");
  if (!measured) return fastest;
  if (timed && fastest.projection.laps !== measured.projection.laps) return measured;
  const gain = candidateSeconds(measured) - candidateSeconds(fastest);
  return gain <= largerMargin(fastest, measured) + TIME_EPS ? measured : fastest;
}

function beatsMargin(challenger: Candidate, incumbent: Candidate, timed: boolean): boolean {
  if (timed && challenger.projection.laps !== incumbent.projection.laps) return challenger.projection.laps > incumbent.projection.laps;
  const gain = candidateSeconds(incumbent) - candidateSeconds(challenger);
  return gain > largerMargin(challenger, incumbent) + TIME_EPS;
}

/** Starts from the fewest stops and takes more only when they gain more than the error margin. */
function recommendCandidate(search: RaceSearch, compare: (a: Candidate, b: Candidate) => number): Candidate {
  const { timed, bestByStrategy, bestByStopCount } = search;
  const stopCounts = [...bestByStopCount.keys()].sort((a, b) => a - b);
  let recommended: Candidate | null = null;
  for (const stops of stopCounts) {
    const fastestFirst = [...bestByStrategy.values()].filter((candidate) => candidate.futureStops === stops).sort(compare);
    const best = preferMeasured(fastestFirst, timed);
    if (!recommended || beatsMargin(best, recommended, timed)) recommended = best;
  }
  return recommended!;
}

/** Up to four plans: the best, the recommended one, and one with another stop count when there is any. */
function selectAlternatives(sorted: readonly Candidate[], recommended: Candidate): Candidate[] {
  const selected = sorted.slice(0, 4);
  const last = selected.length - 1;
  if (!selected.includes(recommended)) selected[last] = recommended;
  const { futureStops } = selected[0]!;
  if (selected.every((candidate) => candidate.futureStops === futureStops)) {
    const other = sorted.find((candidate) => candidate.futureStops !== futureStops);
    if (other) selected[selected[last] === recommended ? last - 1 : last] = other;
  }
  return selected;
}

function findFastest(ordered: readonly Candidate[], timed: boolean): Candidate {
  let fastest = ordered[0]!;
  for (const candidate of ordered) {
    if (compareRawTime(candidate, fastest, timed) < 0) fastest = candidate;
  }
  return fastest;
}

function findFewestStops(ordered: readonly Candidate[], timed: boolean): Candidate {
  let fewest = ordered[0]!;
  for (const candidate of ordered) {
    if (candidate.futureStops < fewest.futureStops
      || (candidate.futureStops === fewest.futureStops && compareRawTime(candidate, fewest, timed) < 0)) {
      fewest = candidate;
    }
  }
  return fewest;
}

/** Turns the search result into the offered plans, recommended first. */
function rankPlans(search: RaceSearch): RankedPlan[] {
  const { ctx, timed } = search;
  const compare = (a: Candidate, b: Candidate) => compareAcrossStrategies(ctx, a, b, timed);
  const recommended = recommendCandidate(search, compare);
  const sorted = [...search.bestByStrategy.values()].sort(compare);
  const rest = selectAlternatives(sorted, recommended).filter((candidate) => candidate !== recommended).sort(compare);
  const ordered = [recommended, ...rest];
  const fastest = findFastest(ordered, timed);
  const fewest = findFewestStops(ordered, timed);

  const recommendedSeconds = recommended.projection.raceSeconds;
  return ordered.map((candidate) => {
    const tags: RankedPlan["tags"] = [];
    if (candidate === recommended) tags.push("recommended");
    if (candidate === fastest) tags.push("fastest");
    if (candidate === fewest) tags.push("fewest-stops");
    const raceSeconds = candidate.projection.raceSeconds;
    return {
      stints: candidate.stints,
      conditionsSource: candidate.sources,
      projection: candidate.projection,
      deltaSeconds: recommendedSeconds == null || raceSeconds == null ? 0 : raceSeconds - recommendedSeconds,
      label: candidate.label,
      tags,
      stopWindows: computeStopWindows(ctx, candidate.setup, candidate.lengths, candidate.repairFlags, candidate.evaluation),
      repairAtStop: candidate.repairFlags,
    };
  });
}

function solveRace(ctx: Context, minTotal: number, maxTotal: number | null): RankedPlan[] {
  assertStopLimits(minTotal, maxTotal);
  if (ctx.remainingLaps <= 0) {
    throw optimizeFailure("no-feasible-plan", "No laps remain to plan", null, "laps");
  }
  if (!hasAnyCandidate(ctx)) return coldStartFallback(ctx, minTotal, maxTotal);

  const physical = physicalMinFutureStops(ctx);
  const range = allowedFutureStops(ctx, minTotal, maxTotal, physical);
  assertStopRangeFits(ctx, range, minTotal, maxTotal);

  const search: RaceSearch = {
    ctx,
    minTotal,
    timed: ctx.input.raceLength?.mode === "time",
    bestByStrategy: new Map(),
    bestByStopCount: new Map(),
  };
  const mostStops = Math.min(range.min + 3, range.max, ctx.remainingLaps - 1);
  for (let futureStops = range.min; futureStops <= mostStops; futureStops++) searchStopCount(search, futureStops);

  if (search.bestByStrategy.size === 0) {
    throw optimizeFailure("no-feasible-plan", "No feasible race plan satisfies fuel, tyre and compound rules", null, physical.constraint);
  }
  return rankPlans(search);
}

function buildSyntheticSource(ctx: Context, compound: CompoundValue): StintSummary | RacePlanBaseline | null {
  if (compound === null) return null;
  const fuelRate = ctx.fuelRate ?? 0;
  const wearRate = ctx.wearRates.get(compoundKey(compound)) ?? 0;
  const metric = (value: number, unit: "L/lap" | "tankFraction/lap" | "wearFraction/lap") => ({
    value,
    unit,
    eligibleLaps: 1,
    source: null,
    provisional: false,
    unavailableReason: null,
  });
  const compounds: FourWheels<string | null> = [compound, compound, compound, compound];
  const source = {
    gameId: ctx.gameId,
    fuelUnit: ctx.fuelUnit,
    compounds,
    fuel: metric(fuelRate, ctx.fuelUnit === "L" ? "L/lap" : "tankFraction/lap"),
    tires: [metric(wearRate, "wearFraction/lap"), metric(wearRate, "wearFraction/lap"), metric(wearRate, "wearFraction/lap"), metric(wearRate, "wearFraction/lap")],
    averageLapSeconds: ctx.baseline?.averageLapSeconds ?? null,
    weather: ctx.defaultCondition === "dry" ? "dry" : ctx.defaultCondition === "wet" ? "wet" : "unknown",
  } as unknown as StintSummary | RacePlanBaseline;
  return source;
}

function validFallbackCompound(ctx: Context, wetness: WetnessBucket, startLap: number, endLap: number, baselineCompound: CompoundValue): CompoundValue {
  if (compoundFeasibleForWetness(ctx.gameId, baselineCompound, wetness)) return baselineCompound;
  let previousEnd = 0;
  for (const stint of ctx.input.stints) {
    const stintStart = previousEnd + 1;
    previousEnd = stint.endLap;
    if (stint.endLap < startLap || stintStart > endLap) continue;
    for (const candidate of stint.compounds) {
      if (candidate != null && compoundFeasibleForWetness(ctx.gameId, candidate, wetness)) return candidate;
    }
  }
  if (wetness === "dry") return ctx.gameId === "acc" || ctx.gameId === "ac-evo" ? "dry_compound" : "dry";
  if (wetness === "wet" || wetness === "very-wet") return ctx.gameId === "acc" || ctx.gameId === "ac-evo" ? "wet_compound" : "wet";
  if (wetness === "damp") return "inter";
  return baselineCompound;
}

function coldStartFallback(ctx: Context, minTotal: number, maxTotal: number | null): RankedPlan[] {
  if (ctx.remainingLaps <= 0) throw optimizeFailure("no-feasible-plan", "No laps remain to plan", null, "laps");
  const stintBaseline = ctx.input.stints
    .map((stint) => (stint as { baseline?: RacePlanBaseline | null }).baseline ?? null)
    .find((value): value is RacePlanBaseline => value != null) ?? null;
  const source = ctx.input.baseline ?? ctx.evidence.baseline ?? stintBaseline ?? buildSyntheticSource(ctx, ctx.input.stints[0]?.compounds[0] ?? null);
  if (!source) throw optimizeFailure("no-feasible-plan", "No source evidence for fewest-stops fallback", null, "compounds");
  if (!Number.isFinite(ctx.capacity)) throw optimizeFailure("no-feasible-plan", "No fuel capacity for fewest-stops fallback", null, "fuel");
  const generated = generateRacePlanStints(
    source,
    ctx.remainingLaps,
    ctx.capacity,
    ctx.reserve,
    ctx.thresholds,
    ctx.energyReserveFraction,
    ctx.safetyMargin,
  );
  if (!generated || generated.length === 0) {
    throw optimizeFailure("no-feasible-plan", "No feasible race plan can be generated without pace evidence");
  }

  const desiredFutureStops = Math.max(generated.length - 1, Math.max(0, minTotal - ctx.stopsMade));
  const desiredStints = Math.max(1, Math.min(ctx.remainingLaps, desiredFutureStops + 1));
  const generatedEff = generated.map((stint) => ({ ...stint }));
  let splitForMinimum = false;
  while (generatedEff.length < desiredStints) {
    let splitIndex = -1;
    let splitSpan = 0;
    let previousEnd = 0;
    for (let index = 0; index < generatedEff.length; index++) {
      const end = generatedEff[index]!.endLap;
      const span = end - previousEnd;
      if (span >= 2 && span > splitSpan) {
        splitSpan = span;
        splitIndex = index;
      }
      previousEnd = end;
    }
    if (splitIndex < 0) break;
    const current = generatedEff[splitIndex]!;
    const currentStart = splitIndex === 0 ? 0 : generatedEff[splitIndex - 1]!.endLap;
    const midpoint = currentStart + Math.floor(splitSpan / 2);
    const first = { ...current, endLap: midpoint };
    const second = { ...current, endLap: current.endLap };
    delete (second as { changeTires?: boolean }).changeTires;
    generatedEff.splice(splitIndex, 1, first, second);
    splitForMinimum = true;
  }
  if (splitForMinimum) {
    const effLengths = generatedEff.map((stint, index) => stint.endLap - (index === 0 ? 0 : generatedEff[index - 1]!.endLap));
    for (let index = 0; index < generatedEff.length; index++) {
      generatedEff[index]!.startFuel = startFuelForStint(ctx, effLengths, index);
    }
  }
  generated.length = 0;
  generated.push(...generatedEff);
  const stops = generated.length - 1;
  const totalStops = ctx.stopsMade + stops;
  if (maxTotal != null && totalStops > maxTotal && !ctx.live) {
    const firstConstraint: RacePlanOptimizeConstraint = generated.length > 1 ? "fuel" : "tyres";
    throw optimizeFailure(
      "limit-cannot-be-met",
      `Race cannot finish within maxPitStops=${maxTotal}: ${firstConstraint} requires at least ${stops} stop${stops === 1 ? "" : "s"}`,
      "maxPitStops",
      firstConstraint,
    );
  }

  const stints: RacePlanStintInput[] = [];
  const conditions: WetnessBucket[] = [];
  const sources: ConditionsSource[] = [];
  const estimatedLap = ctx.baseline?.averageLapSeconds != null && ctx.baseline.averageLapSeconds > 0 ? ctx.baseline.averageLapSeconds : 90;
  const initialCompounds = ctx.startingCompound !== undefined ? ctx.startingCompound : generated[0]!.compounds[0] ?? null;
  let previousLap = 0;
  let cursor = 0;
  for (let j = 0; j < generated.length; j++) {
    const generatedStint = generated[j]!;
    const length = generatedStint.endLap - previousLap;
    const startLap = ctx.completedLaps + previousLap + 1;
    const endLap = ctx.completedLaps + generatedStint.endLap;
    const startSec = cursor;
    const endSec = startSec + length * estimatedLap;
    const assignment = conditionForRange(ctx, startLap, endLap, startSec, endSec);
    conditions.push(assignment.wetness);
    sources.push(assignment.source);
    const chosen = validFallbackCompound(ctx, assignment.wetness, startLap, endLap, initialCompounds);
    const compounds: FourWheels<string | null> = [chosen, chosen, chosen, chosen];
    const fuelAdded = ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0 ? length * ctx.fuelRate : 0;
    const stint: RacePlanStintInput = {
      ...generatedStint,
      endLap,
      startFuel: ctx.live && j === 0 && ctx.initial?.fuel != null ? ctx.initial.fuel : generatedStint.startFuel,
      compounds,
    };
    if (assignment.source !== "default" || compoundKey(chosen) !== compoundKey(initialCompounds)) {
      stint.expectedConditions = assignment.wetness;
    }
    stints.push(stint);
    if (j < generated.length - 1) {
      const tyreChanged = generatedStint.changeTires !== false;
      const service = pitLossForService(ctx, fuelAdded, tyreChanged, 0);
      cursor = endSec + service.loss;
    } else {
      cursor = endSec;
    }
    previousLap = generatedStint.endLap;
  }

  let pitSeconds = 0;
  for (let j = 1; j < stints.length; j++) {
    const length = stints[j]!.endLap - stints[j - 1]!.endLap;
    const fuelAdded = ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0 ? length * ctx.fuelRate : 0;
    const tyreChanged = stints[j]!.changeTires !== false;
    const service = pitLossForService(ctx, fuelAdded, tyreChanged, 0);
    if (!service.hasService) {
      throw optimizeFailure("no-feasible-plan", "Fewest-stops fallback produced a stop without service");
    }
    pitSeconds += service.loss;
  }
  const marginSeconds = ctx.pitTime.standardError * stops;
  const projection: PlanProjection = {
    raceSeconds: null,
    laps: ctx.remainingLaps,
    stops,
    pitSeconds,
    marginSeconds,
    confidence: "low",
    basis: "fewest-stops",
  };

  const compoundSeq = stints.map((stint) => stint.compounds[0] ?? null);
  const maxAllowedByCompound = new Map<string, number>();
  const maxFor = (compound: CompoundValue): number => {
    const key = compoundKey(compound);
    const existing = maxAllowedByCompound.get(key);
    if (existing != null) return existing;
    const cliff = ctx.thresholds(compound ?? "default")?.cliffPct;
    const maxWear = Number.isFinite(cliff) ? 1 - cliff / 100 : 0;
    const rate = ctx.wearRates.get(key) ?? 0;
    const tireCap = rate > 0 ? wholeLaps(maxWear / rate) : ctx.remainingLaps;
    const fuelCap = ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0 && ctx.capacity !== Number.POSITIVE_INFINITY
      ? wholeLaps((ctx.capacity - ctx.reserve) / ctx.fuelRate)
      : ctx.remainingLaps;
    const energyCap = ctx.energyRate != null && ctx.energyRate > 0 ? wholeLaps((1 - ctx.energyReserveFraction) / ctx.energyRate) : ctx.remainingLaps;
    const max = Math.max(1, Math.min(ctx.remainingLaps, tireCap, fuelCap, energyCap));
    maxAllowedByCompound.set(key, max);
    return max;
  };
  const stopWindows: { earliest: number; ideal: number; latest: number }[] = [];
  for (let p = 0; p < stops; p++) {
    const ideal = stints[p]!.endLap;
    const prevStart = p === 0 ? ctx.completedLaps : stints[p - 1]!.endLap;
    const Lprev = ideal - prevStart;
    const Lnext = stints[p + 1]!.endLap - ideal;
    const capPrev = maxFor(compoundSeq[p] ?? null);
    const capNext = maxFor(compoundSeq[p + 1] ?? null);
    const minDelta = Math.max(-(Lnext - 1), Lnext - capNext);
    const maxDelta = Math.min(Lprev - 1, capPrev - Lprev);
    stopWindows.push({ earliest: ideal + Math.min(0, minDelta), ideal, latest: ideal + Math.max(0, maxDelta) });
  }

  return [{
    stints,
    conditionsSource: sources,
    projection,
    deltaSeconds: 0,
    label: buildLabel(stops, compoundSeq),
    tags: ["recommended", "fastest", "fewest-stops"],
    stopWindows,
    repairAtStop: new Array<boolean>(stops).fill(false),
  }];
}

function runOptimizer(
  input: OptimizeRacePlanInput,
  evidence: OptimizeRacePlanEvidence,
  thresholds: (compound: string) => TireThresholds,
  forecast?: readonly ForecastSample[] | null,
  fromLap?: number,
  state?: OptimizeRacePlanState | null,
): RankedPlan[] {
  const minRaw = input.minPitStops;
  const maxRaw = input.maxPitStops;
  if (minRaw != null && (!Number.isInteger(minRaw) || minRaw < 0)) {
    throw optimizeFailure("invalid-pit-stop-limits", "Minimum pit stops must be a non-negative integer", "minPitStops");
  }
  if (maxRaw != null && (!Number.isInteger(maxRaw) || maxRaw < 0)) {
    throw optimizeFailure("invalid-pit-stop-limits", "Maximum pit stops must be a non-negative integer", "maxPitStops");
  }
  if (minRaw != null && maxRaw != null && minRaw > maxRaw) {
    throw optimizeFailure("invalid-pit-stop-limits", "Minimum pit stops cannot exceed maximum pit stops", "minPitStops");
  }
  const minTotal = minRaw ?? defaultMinPitStops(input.gameId, input.totalLaps);
  const maxTotal = maxRaw ?? null;
  const ctx = buildContext(input, evidence, thresholds, forecast, fromLap, state);
  return solveRace(ctx, minTotal, maxTotal);
}


export function optimizeRacePlan(
  input: OptimizeRacePlanInput,
  evidence: OptimizeRacePlanEvidence,
  thresholds: (compound: string) => TireThresholds,
  forecast?: readonly ForecastSample[] | null,
  fromLap?: number,
  state?: OptimizeRacePlanState | null,
): RankedPlan[] {
  const result = optimizeRacePlanResult(input, evidence, thresholds, forecast, fromLap, state);
  if (!result.ok) throw new RacePlanOptimizeError(result.error);
  return result.plans;
}

export function optimizeRacePlanResult(
  input: OptimizeRacePlanInput,
  evidence: OptimizeRacePlanEvidence,
  thresholds: (compound: string) => TireThresholds,
  forecast?: readonly ForecastSample[] | null,
  fromLap?: number,
  state?: OptimizeRacePlanState | null,
): OptimizeRacePlanResult {
  try {
    return { ok: true, plans: runOptimizer(input, evidence, thresholds, forecast, fromLap, state) };
  } catch (error) {
    if (error instanceof RacePlanOptimizeError) {
      return {
        ok: false,
        error: {
          code: error.code,
          limit: error.limit,
          constraint: error.constraint,
          message: error.message,
        },
      };
    }
    throw error;
  }
}
