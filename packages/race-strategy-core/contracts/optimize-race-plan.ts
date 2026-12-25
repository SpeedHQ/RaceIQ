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
const NULL_COMPOUND_KEY = "\u0000";

type CompoundValue = string | null;
type ConditionsSource = "forecast" | "driver" | "default";

export interface OptimizeRacePlanRates {
  fuelPerLap?: number | null;
  energyPerLap?: number | null;
  wearPerLap?: Record<string, number>;
}

export interface OptimizeRacePlanInput extends RacePlanInput {
  baseline?: RacePlanBaseline | null;
  rates?: OptimizeRacePlanRates;
  measuredStintAgeLaps?: Record<string, number>;
}

export interface OptimizeRacePlanEvidence extends PaceEvidence {
  baseline?: RacePlanBaseline | null;
  rates?: OptimizeRacePlanRates;
  measuredStintAgeLaps?: Record<string, number>;
}

export interface OptimizeRacePlanDamage {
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

export type RacePlanOptimizeErrorCode = "invalid-pit-stop-limits" | "limit-cannot-be-met" | "no-feasible-plan";
export type RacePlanLimitName = "minPitStops" | "maxPitStops";
export type RacePlanOptimizeConstraint = "fuel" | "tyres" | "energy" | "compounds" | "laps" | "stints";

export interface RacePlanOptimizeFailure {
  code: RacePlanOptimizeErrorCode;
  limit: RacePlanLimitName | null;
  constraint: RacePlanOptimizeConstraint | null;
  message: string;
}

export class RacePlanOptimizeError extends Error {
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
      driver = segment.wetness;
      break;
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

function pitLossForService(ctx: Context, fuelAdded: number, tyresChanged: boolean, energyAdded: number, repairSeconds = 0): { variable: number; loss: number; hasService: boolean } {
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

function greedyLengths(setup: PlanSetup): number[] | null {
  const ctx = setup.ctx;
  const N = ctx.remainingLaps;
  const s = setup.seq.length;
  if (N < s) return null;
  const lengths = new Array<number>(s).fill(1);
  const runTotals = setup.runs.map(() => 0);
  for (let j = 0; j < s; j++) {
    if (setup.maxStintLaps[j]! < 1) return null;
    const run = setup.runs[setup.runOfStint[j]!]!;
    runTotals[run.id] = runTotals[run.id]! + 1;
    if (runTotals[run.id]! > setup.maxRunLaps[run.id]!) return null;
  }
  let remaining = N - s;
  while (remaining > 0) {
    let bestJ = -1;
    let bestMarginal = Number.POSITIVE_INFINITY;
    for (let j = 0; j < s; j++) {
      const length = lengths[j]!;
      if (length >= setup.maxStintLaps[j]!) continue;
      const run = setup.runs[setup.runOfStint[j]!]!;
      if (runTotals[run.id]! >= setup.maxRunLaps[run.id]!) continue;
      const marginal = marginalFor(setup, lengths, runTotals, j);
      if (!Number.isFinite(marginal)) return null;
      if (bestJ === -1) {
        bestJ = j;
        bestMarginal = marginal;
      } else if (marginal < bestMarginal - EPS) {
        bestJ = j;
        bestMarginal = marginal;
      } else if (Math.abs(marginal - bestMarginal) <= EPS) {
        const softer = compareSofter(ctx, setup.seq[j]!, setup.seq[bestJ]!);
        if (softer < 0 || (softer === 0 && (length < lengths[bestJ]! || (length === lengths[bestJ]! && j < bestJ)))) {
          bestJ = j;
          bestMarginal = marginal;
        }
      }
    }
    if (bestJ < 0) return null;
    lengths[bestJ] = lengths[bestJ]! + 1;
    const run = setup.runs[setup.runOfStint[bestJ]!]!;
    runTotals[run.id] = runTotals[run.id]! + 1;
    remaining--;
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

function evaluateLengths(setup: PlanSetup, lengths: number[], repairFlags: boolean[]): PlanEvaluation | null {
  const ctx = setup.ctx;
  const N = ctx.remainingLaps;
  const s = setup.seq.length;
  if (lengths.length !== s || repairFlags.length !== s - 1) return null;
  let totalLength = 0;
  const runTotals = setup.runs.map(() => 0);
  for (let j = 0; j < s; j++) {
    const L = lengths[j]!;
    if (!Number.isInteger(L) || L < 1 || L > setup.maxStintLaps[j]!) return null;
    const runId = setup.runOfStint[j]!;
    runTotals[runId] = runTotals[runId]! + L;
    if (runTotals[runId]! > setup.maxRunLaps[runId]!) return null;
    totalLength += L;
  }
  if (totalLength !== N) return null;

  const driveTimes: number[] = new Array(s).fill(0);
  const runUsed = setup.runs.map(() => 0);
  let cumulativeLapsBefore = 0;
  let totalDrive = 0;
  for (let j = 0; j < s; j++) {
    const L = lengths[j]!;
    const cell = setup.cells[j]!;
    const run = setup.runs[setup.runOfStint[j]!]!;
    const offsetInRun = runUsed[run.id]!;
    let drive = cell.baseLapSeconds * L;
    drive += run.wearSlope * (
      L * (run.startWearMean + offsetInRun * run.wearRate)
      + run.wearRate * L * (L - 1) / 2
    );
    if (cell.fuelSlope != null && ctx.fuelRate != null && ctx.fuelRate > 0) {
      if (ctx.refueling) {
        if (j === 0 && ctx.live && ctx.initial?.fuel != null) {
          drive += cell.fuelSlope * (L * ctx.initial.fuel - ctx.fuelRate * L * (L - 1) / 2);
        } else {
          drive += cell.fuelSlope * (L * ctx.reserve + ctx.fuelRate * L * (L + 1) / 2);
        }
      } else {
        const initialFuel = ctx.live ? (ctx.initial?.fuel ?? ctx.capacity) : ctx.capacity;
        const fuelStart = initialFuel - cumulativeLapsBefore * ctx.fuelRate;
        drive += cell.fuelSlope * (L * fuelStart - ctx.fuelRate * L * (L - 1) / 2);
      }
    }
    if (!Number.isFinite(drive)) return null;
    driveTimes[j] = drive;
    totalDrive += drive;
    runUsed[run.id] = offsetInRun + L;
    cumulativeLapsBefore += L;
  }

  const stopLosses: number[] = new Array(Math.max(0, s - 1)).fill(0);
  let pitSeconds = 0;
  let cursor = 0;
  const stintStart: number[] = new Array(s).fill(0);
  const stintEnd: number[] = new Array(s).fill(0);
  for (let j = 0; j < s; j++) {
    stintStart[j] = cursor;
    stintEnd[j] = cursor + driveTimes[j]!;
    cursor = stintEnd[j]!;
    if (j < s - 1) {
      const nextJ = j + 1;
      const nextL = lengths[nextJ]!;
      const fuelAdded = ctx.refueling && ctx.fuelRate != null && ctx.fuelRate > 0 ? nextL * ctx.fuelRate : 0;
      const energyAdded = ctx.energyRate != null && ctx.energyRate > 0 ? nextL * ctx.energyRate : 0;
      const repair = repairFlags[j] ? (ctx.damage?.repairSeconds ?? 0) : 0;
      const service = pitLossForService(ctx, fuelAdded, setup.fresh[nextJ]!, energyAdded, repair);
      if (!service.hasService) return null;
      stopLosses[j] = service.loss;
      pitSeconds += service.loss;
      cursor += service.loss;
    }
  }

  let damagedLaps = 0;
  let damageTime = 0;
  let damageMargin = 0;
  if (ctx.damage) {
    const repairStop = repairFlags.findIndex((flag) => flag);
    if (repairStop >= 0) {
      damagedLaps = lengths.slice(0, repairStop + 1).reduce((sum, value) => sum + value, 0);
    } else {
      damagedLaps = N;
    }
    damageTime = ctx.damage.costPerLap * damagedLaps;
    damageMargin = ctx.damage.costStandardError * damagedLaps;
  }

  let margin = ctx.pitTime.standardError * (s - 1);
  let overrun = false;
  let allCellsMeasured = true;
  for (let j = 0; j < s; j++) {
    const cell = setup.cells[j]!;
    margin += cell.standardError * lengths[j]!;
    if (cell.validLaps < 5 || cell.confidence !== "measured") allCellsMeasured = false;
  }
  for (const run of setup.runs) {
    const totalAge = run.startAge + runTotals[run.id]!;
    const trusted = Math.max(run.measuredAge * 1.2, run.measuredAge + 2);
    const over = Math.max(0, totalAge - Math.floor(trusted + EPS));
    if (over > 0) {
      overrun = true;
      margin += run.standardError * over;
    }
  }
  margin += damageMargin;

  const confidence: "measured" | "low" = !overrun && allCellsMeasured && ctx.pitTime.source === "measured" ? "measured" : "low";
  const total = totalDrive + pitSeconds + damageTime;
  if (!Number.isFinite(total) || !Number.isFinite(margin)) return null;
  return {
    lengths: lengths.slice(),
    driveTimes,
    stintStart,
    stintEnd,
    stopLosses,
    totalDrive,
    pitSeconds,
    marginSeconds: margin,
    total,
    confidence,
  };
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

function buildContext(input: OptimizeRacePlanInput, evidence: OptimizeRacePlanEvidence, thresholds: (compound: string) => TireThresholds, forecast: readonly ForecastSample[] | null | undefined, fromLap: number | undefined, state: OptimizeRacePlanState | null | undefined): Context {
  if (!Number.isInteger(input.totalLaps) || input.totalLaps < 1) {
    throw optimizeFailure("no-feasible-plan", "Race distance is invalid");
  }
  const completedRaw = fromLap ?? state?.lap ?? state?.completedLaps ?? 0;
  const completedLaps = Number.isFinite(completedRaw) ? Math.min(input.totalLaps, Math.max(0, Math.floor(completedRaw))) : 0;
  const remainingLaps = input.totalLaps - completedLaps;
  const live = completedLaps > 0 || state != null;
  const stopsMade = Math.max(0, Math.floor(state?.stopsMade ?? 0));
  const stintBaseline = input.stints
    .map((stint) => (stint as { baseline?: RacePlanBaseline | null }).baseline ?? null)
    .find((value): value is RacePlanBaseline => value != null) ?? null;
  const baseline = input.baseline ?? evidence.baseline ?? stintBaseline;
  const safetyMargin = input.generation?.safetyMarginFraction ?? 0;
  const refueling = supportsRaceRefueling(input.gameId);
  const rates = input.rates ?? evidence.rates;

  const inputAny = input as unknown as Record<string, unknown>;
  const evidenceAny = evidence as unknown as Record<string, unknown>;
  const ratesRecord = rates as unknown as Record<string, unknown> | undefined;
  const explicitFuel = finiteRate(rates?.fuelPerLap) ? rates.fuelPerLap
    : finiteRate(ratesRecord?.fuel) ? ratesRecord.fuel as number
    : finiteRate(inputAny.fuelPerLap) ? inputAny.fuelPerLap as number
    : finiteRate(evidenceAny.fuelPerLap) ? evidenceAny.fuelPerLap as number
    : finiteRate(inputAny.fuelRate) ? inputAny.fuelRate as number
    : finiteRate(evidenceAny.fuelRate) ? evidenceAny.fuelRate as number
    : undefined;
  let fuelRate: number | null = null;
  if (finiteRate(explicitFuel)) {
    fuelRate = explicitFuel;
  } else if (baseline) {
    const expectedUnit = input.fuelUnit === "L" ? "L/lap" : "tankFraction/lap";
    if (baseline.fuelUnit === input.fuelUnit && baseline.fuel.unit === expectedUnit) {
      const planned = planningRate(baseline, "fuel", safetyMargin) ?? baseline.fuel.value;
      if (finiteRate(planned)) fuelRate = planned;
    }
  }

  let energyRate: number | null = null;
  if (input.gameId === "lmu") {
    const explicitEnergy = finiteRate(rates?.energyPerLap) ? rates.energyPerLap
      : finiteRate(inputAny.energyPerLap) ? inputAny.energyPerLap as number
      : finiteRate(evidenceAny.energyPerLap) ? evidenceAny.energyPerLap as number
      : undefined;
    if (finiteRate(explicitEnergy)) {
      energyRate = explicitEnergy;
    } else if (baseline?.gameId === "lmu" && baseline.virtualEnergy && baseline.virtualEnergy.unit === "energyFraction/lap") {
      const planned = planningRate(baseline, "energy", safetyMargin) ?? baseline.virtualEnergy.value;
      if (finiteRate(planned)) energyRate = planned;
    }
  }

  const capacity = input.generation?.fuelCapacity ?? (input.fuelUnit === "tankFraction" ? 1 : Number.POSITIVE_INFINITY);
  const reserve = input.generation?.fuelReserve ?? 0;
  const energyReserveFraction = input.generation?.energyReserveFraction ?? 0;

  const driverSegments: DriverSegment[] = [];
  let previousEnd = 0;
  for (const stint of input.stints) {
    if (stint.expectedConditions != null) {
      driverSegments.push({ startLap: previousEnd + 1, endLap: stint.endLap, wetness: stint.expectedConditions });
    }
    previousEnd = stint.endLap;
  }
  const defaultCondition: WetnessBucket = input.weather === "dry" ? "dry" : input.weather === "wet" ? "wet" : "unknown";

  const forecastIntervals: ForecastInterval[] = [];
  if (forecast && forecast.length > 0) {
    const sorted = forecast
      .filter((sample) => Number.isFinite(sample.minutesFromNow) && sample.minutesFromNow >= 0)
      .slice()
      .sort((a, b) => a.minutesFromNow - b.minutesFromNow);
    for (let index = 0; index < sorted.length; index++) {
      const sample = sorted[index]!;
      const next = sorted[index + 1];
      forecastIntervals.push({
        t0: sample.minutesFromNow * 60,
        t1: next ? next.minutesFromNow * 60 : Number.POSITIVE_INFINITY,
        wetness: sample.wetness,
      });
    }
  }

  const partialContext = {
    input,
    evidence,
    baseline,
    gameId: input.gameId,
    totalLaps: input.totalLaps,
    completedLaps,
    remainingLaps,
    live,
    stopsMade,
    fuelUnit: input.fuelUnit,
    capacity,
    reserve,
    energyReserveFraction,
    safetyMargin,
    fuelRate,
    energyRate,
    refueling,
    pitTime: evidence.pitTime,
    thresholds,
    cells: evidence.cells,
    driverSegments,
    defaultCondition,
    forecast: forecastIntervals,
    initial: null as InitialRaceState | null,
    startingCompound: undefined as CompoundValue | undefined,
    damage: evaluateHasDamagedCost(state?.damage),
  };

  const wearRates = new Map<string, number>();
  const durability = new Map<string, number>();
  const baseMin = new Map<string, number>();
  const measuredAge = new Map<string, number>();
  const seenCompounds = new Map<string, CompoundValue>();
  for (const cell of evidence.cells) seenCompounds.set(compoundKey(cell.compound), cell.compound);
  for (const [key, compound] of seenCompounds) {
    const cells = evidence.cells.filter((cell) => compoundKey(cell.compound) === key);
    const rate = resolveWearRate(partialContext, compound, cells[0]);
    wearRates.set(key, rate);
    const cliffs = thresholds(compound ?? "default");
    const cliff = cliffs?.cliffPct;
    const maxWear = Number.isFinite(cliff) ? Math.max(0, 1 - cliff / 100) : 0;
    durability.set(key, rate > 0 ? maxWear / rate : 1e9);
    baseMin.set(key, Math.min(...cells.map((cell) => cell.baseLapSeconds).filter((value) => Number.isFinite(value))));
    measuredAge.set(key, resolveMeasuredAge(partialContext, compound, cells[0]!));
  }

  let initial: InitialRaceState | null = null;
  if (live) {
    let compounds: FourWheels<string | null>;
    const knownCompounds = state?.compounds ?? state?.fittedCompounds;
    if (knownCompounds) {
      compounds = [...knownCompounds];
    } else {
      const nextLap = Math.min(input.totalLaps, completedLaps + 1);
      const covering = input.stints.find((stint) => stint.endLap >= nextLap);
      compounds = covering ? [...covering.compounds] : baseline ? [...baseline.compounds] : [null, null, null, null];
    }
    const uniformCompound = compounds.every((compound) => compound === compounds[0])
      ? compounds[0]
      : compounds.find((compound) => compound !== null) ?? null;
    const covering = input.stints.find((stint) => stint.endLap >= Math.min(input.totalLaps, completedLaps + 1));
    let previousStintEnd = 0;
    for (const stint of input.stints) {
      if (stint.endLap >= completedLaps) {
        previousStintEnd = input.stints[input.stints.indexOf(stint) - 1]?.endLap ?? 0;
        break;
      }
    }
    const fallbackLapsInStint = Math.max(0, completedLaps - previousStintEnd);
    const uniformWearRate = wearRates.get(compoundKey(uniformCompound)) ?? 0;
    const fallbackWear = Math.min(1, fallbackLapsInStint * uniformWearRate);
    const stateWear = state?.wear;
    const wearValues = stateWear ? stateWear.filter((value): value is number => value != null && Number.isFinite(value)) : [];
    const wearMean = wearValues.length > 0 ? wearValues.reduce((sum, value) => sum + value, 0) / wearValues.length : fallbackWear;
    const wearMax = wearValues.length > 0 ? Math.max(...wearValues) : fallbackWear;
    const ageValues = state?.tyreAgeLaps ? state.tyreAgeLaps.filter((value): value is number => value != null && Number.isFinite(value)) : [];
    const fallbackAge = fallbackLapsInStint;
    const tyreAge = ageValues.length > 0 ? Math.max(...ageValues) : fallbackAge;
    let fuel: number | null = state?.fuel != null && Number.isFinite(state.fuel) && state.fuel >= 0
      ? state.fuel
      : null;
    if (fuel == null && fuelRate != null && fuelRate > 0) {
      if (!refueling) {
        fuel = Math.max(0, capacity - completedLaps * fuelRate);
      } else if (covering && covering.startFuel != null) {
        fuel = Math.max(0, covering.startFuel - fallbackLapsInStint * fuelRate);
      }
    }
    initial = {
      compound: uniformCompound,
      compounds,
      wearMean,
      wearMax,
      tyreAge,
      fuel,
    };
  }

  const ctx: Context = {
    ...partialContext,
    wearRates,
    durability,
    baseMin,
    measuredAge,
    initial,
    startingCompound: live || input.startingCompound == null ? undefined : recordedCompound(seenCompounds, input.startingCompound),
  };

  if (!refueling && fuelRate != null && fuelRate > 0 && initial != null) {
    const available = initial.fuel ?? capacity;
    if (available - reserve < remainingLaps * fuelRate - EPS) {
      throw optimizeFailure("no-feasible-plan", "Race cannot finish without refuelling: fuel capacity is insufficient", null, "fuel");
    }
  }
  if (!refueling && fuelRate != null && fuelRate > 0 && initial == null) {
    if (capacity - reserve < remainingLaps * fuelRate - EPS) {
      throw optimizeFailure("no-feasible-plan", "Race cannot finish without refuelling: fuel capacity is insufficient", null, "fuel");
    }
  }
  return ctx;
}

function requiredRaceConditions(ctx: Context): Set<WetnessBucket> {
  const conditions = new Set<WetnessBucket>();
  const driverByLap = new Array<WetnessBucket | null>(ctx.totalLaps + 1).fill(null);
  for (const segment of ctx.driverSegments) {
    for (let lap = Math.max(ctx.completedLaps + 1, 1); lap <= segment.endLap; lap++) driverByLap[lap] = segment.wetness;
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

function solveRace(ctx: Context, minTotal: number, maxTotal: number | null): RankedPlan[] {
  if (!Number.isInteger(minTotal) || minTotal < 0 || (maxTotal != null && (!Number.isInteger(maxTotal) || maxTotal < 0))) {
    throw optimizeFailure("invalid-pit-stop-limits", "Pit stop limits must be non-negative integers", "minPitStops");
  }
  if (maxTotal != null && minTotal > maxTotal) {
    throw optimizeFailure("invalid-pit-stop-limits", "Minimum pit stops cannot exceed maximum pit stops", "minPitStops");
  }

  if (ctx.remainingLaps <= 0) {
    throw optimizeFailure("no-feasible-plan", "No laps remain to plan", null, "laps");
  }

  if (!hasAnyCandidate(ctx)) return coldStartFallback(ctx, minTotal, maxTotal);

  const physical = physicalMinFutureStops(ctx);
  const requiredFutureByMin = Math.max(0, minTotal - ctx.stopsMade);
  let minFuture = Math.max(requiredFutureByMin, physical.stops);
  let maxFuture: number;

  if (maxTotal != null) {
    const allowedFuture = maxTotal - ctx.stopsMade;
    if (physical.stops > allowedFuture) {
      if (ctx.live) {
        maxFuture = physical.stops;
        minFuture = Math.max(ctx.stopsMade > maxTotal ? 0 : requiredFutureByMin, physical.stops);
      } else {
        throw optimizeFailure(
          "limit-cannot-be-met",
          `Race cannot finish within maxPitStops=${maxTotal}: ${physical.constraint} requires at least ${physical.stops} stop${physical.stops === 1 ? "" : "s"}`,
          "maxPitStops",
          physical.constraint,
        );
      }
    } else {
      maxFuture = allowedFuture;
    }
  } else {
    maxFuture = ctx.remainingLaps - 1;
  }

  if (minFuture > maxFuture) {
    throw optimizeFailure(
      "limit-cannot-be-met",
      `Race cannot finish within maxPitStops=${maxTotal}: minimum ${minFuture} further stops cannot fit`,
      maxTotal != null && minFuture > maxTotal - ctx.stopsMade ? "maxPitStops" : "minPitStops",
      "stints",
    );
  }
  if (minFuture > ctx.remainingLaps - 1) {
    throw optimizeFailure(
      "limit-cannot-be-met",
      `Race cannot schedule minPitStops=${minTotal}: only ${ctx.remainingLaps - 1} stop${ctx.remainingLaps - 1 === 1 ? "" : "s"} fit in the remaining distance`,
      "minPitStops",
      "laps",
    );
  }

  const minStintCount = minFuture;
  const maxStintCount = Math.min(minFuture + 3, maxFuture, ctx.remainingLaps - 1);

  const timed = ctx.input.raceLength?.mode === "time";
  const bestByStrategy = new Map<string, Candidate>();
  const bestByStopCount = new Map<number, Candidate>();

  const commit = (candidate: Candidate) => {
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
  };

  const processSequence = (seq: CompoundValue[], fresh: boolean[], initialConditions: { wetness: WetnessBucket; source: ConditionsSource }[]) => {
    if (!meetsF1TwoCompoundRule(ctx.gameId, minTotal, seq.map((compound) => ({ compounds: [compound, compound, compound, compound] as FourWheels<string | null> })))) return;
    let conditions = initialConditions.map((condition) => condition.wetness);
    let sources = initialConditions.map((condition) => condition.source);
    for (let iteration = 0; iteration < 3; iteration++) {
      const setup = buildSetup(ctx, seq, fresh, conditions);
      if (!setup) return;
      const lengths = greedyLengths(setup);
      if (!lengths) return;
      const repairFlags = chooseRepairFlags(ctx, lengths);
      const evaluation = evaluateLengths(setup, lengths, repairFlags);
      if (!evaluation) return;
      const actual = computeActualConditions(ctx, lengths, evaluation);
      const wetnessChanged = actual.some((condition, j) => condition.wetness !== conditions[j]);
      sources = actual.map((condition) => condition.source);
      let valid = true;
      for (let j = 0; j < seq.length; j++) {
        if (!compoundFeasibleForWetness(ctx.gameId, seq[j]!, actual[j]!.wetness) || findCell(ctx, seq[j]!, actual[j]!.wetness) == null) {
          valid = false;
          break;
        }
      }
      if (!valid) return;
      if (!wetnessChanged) {
        const candidate = buildCandidate(ctx, setup, lengths, repairFlags, evaluation, conditions, sources);
        commit(candidate);
        return;
      }
      conditions = actual.map((condition) => condition.wetness);
    }
  };

  const enumerateForStops = (futureStops: number) => {
    const s = futureStops + 1;
    if (s > ctx.remainingLaps) return;
    const initialConditions = estimateInitialConditions(ctx, s);
    const scenarioWetness = new Set<WetnessBucket>([ctx.defaultCondition]);
    for (const segment of ctx.driverSegments) scenarioWetness.add(segment.wetness);
    for (const sample of ctx.forecast) scenarioWetness.add(sample.wetness);
    const scenarioList = [...scenarioWetness];
    const allowedForPosition = (): CompoundValue[] => {
      const seen = new Map<string, CompoundValue>();
      for (const wetness of scenarioList) {
        for (const compound of allowedCompounds(ctx, wetness)) {
          const key = compoundKey(compound);
          if (!seen.has(key)) seen.set(key, compound);
        }
      }
      return [...seen.values()].sort((a, b) => compareSofter(ctx, a, b));
    };
    const allowed: CompoundValue[][] = [];
    for (let j = 0; j < s; j++) {
      const fixedStart = ctx.live && ctx.initial ? ctx.initial.compound : ctx.startingCompound;
      if (j === 0 && fixedStart !== undefined) {
        const current = fixedStart;
        const feasible = scenarioList.some((wetness) => compoundFeasibleForWetness(ctx.gameId, current, wetness)
          && findCell(ctx, current, wetness) != null);
        if (!feasible) return;
        allowed.push([current]);
      } else {
        const list = allowedForPosition();
        if (list.length === 0) return;
        allowed.push(list);
      }
    }

    const uniformCondition = initialConditions.every((condition) => condition.wetness === initialConditions[0]!.wetness);
    const orderIndependent = !ctx.live && uniformCondition && scenarioList.length <= 1 && ctx.damage == null
      && ctx.pitTime.fuelSecondsPerUnit <= EPS && ctx.pitTime.tyreChangeSeconds <= EPS;
    if (orderIndependent) {
      const ordered = allowed[0]!.slice().sort((a, b) => compareSofter(ctx, a, b));
      const chosen: CompoundValue[] = [];
      const generate = (depth: number, start: number) => {
        if (depth === s) {
          processSequence(chosen.slice(), new Array<boolean>(s).fill(true), initialConditions);
          return;
        }
        for (let index = start; index < ordered.length; index++) {
          chosen.push(ordered[index]!);
          generate(depth + 1, index);
          chosen.pop();
        }
      };
      generate(0, 0);
      return;
    }

    const extend = (curSeq: CompoundValue[], curFresh: boolean[]) => {
      if (curSeq.length === s) {
        processSequence(curSeq.slice(), curFresh.slice(), initialConditions);
        return;
      }
      const position = curSeq.length;
      const previous = curSeq[position - 1]!;
      for (const compound of allowed[position]!) {
        const same = compoundKey(compound) === compoundKey(previous);
        const canKeep = same && ctx.pitTime.tyreChangeSeconds > EPS && blockHasService(ctx, false, 1)
          && scenarioList.some((wetness) => compoundFeasibleForWetness(ctx.gameId, compound, wetness));
        if (canKeep) {
          curSeq.push(compound);
          curFresh.push(true);
          extend(curSeq, curFresh);
          curSeq.pop();
          curFresh.pop();
          curSeq.push(compound);
          curFresh.push(false);
          extend(curSeq, curFresh);
          curSeq.pop();
          curFresh.pop();
        } else {
          curSeq.push(compound);
          curFresh.push(true);
          extend(curSeq, curFresh);
          curSeq.pop();
          curFresh.pop();
        }
      }
    };

    for (const first of allowed[0]!) {
      extend([first], [true]);
    }
  };

  for (let futureStops = minStintCount; futureStops <= maxStintCount; futureStops++) {
    enumerateForStops(futureStops);
  }

  if (bestByStrategy.size === 0) {
    const message = ctx.refueling
      ? "No feasible race plan satisfies fuel, tyre and compound rules"
      : "No feasible race plan satisfies fuel, tyre and compound rules";
    throw optimizeFailure("no-feasible-plan", message, null, physical.constraint);
  }

  const stopCounts = [...bestByStopCount.keys()].sort((a, b) => a - b);
  for (const stops of stopCounts) {
    const group = [...bestByStrategy.values()]
      .filter((candidate) => candidate.futureStops === stops)
      .sort((a, b) => compareAcrossStrategies(ctx, a, b, timed));
    const fastest = group[0]!;
    bestByStopCount.set(stops, fastest);
    if (fastest.projection.confidence === "low") {
      const measured = group.find((candidate) => candidate.projection.confidence === "measured");
      if (measured) {
        const fastestTime = fastest.projection.raceSeconds ?? Number.POSITIVE_INFINITY;
        const measuredTime = measured.projection.raceSeconds ?? Number.POSITIVE_INFINITY;
        const sameLaps = !timed || fastest.projection.laps === measured.projection.laps;
        const gain = measuredTime - fastestTime;
        const margin = Math.max(fastest.projection.marginSeconds, measured.projection.marginSeconds);
        if (!sameLaps || gain <= margin + TIME_EPS) bestByStopCount.set(stops, measured);
      }
    }
  }
  let recommended = bestByStopCount.get(stopCounts[0]!)!;
  const beatsGate = (challenger: Candidate, incumbent: Candidate): boolean => {
    if (timed) {
      if (challenger.projection.laps !== incumbent.projection.laps) return challenger.projection.laps > incumbent.projection.laps;
    }
    const challengerTime = challenger.projection.raceSeconds ?? Number.POSITIVE_INFINITY;
    const incumbentTime = incumbent.projection.raceSeconds ?? Number.POSITIVE_INFINITY;
    const gain = incumbentTime - challengerTime;
    const margin = Math.max(challenger.projection.marginSeconds, incumbent.projection.marginSeconds);
    return gain > margin + TIME_EPS;
  };
  for (const stops of stopCounts.slice(1)) {
    const challenger = bestByStopCount.get(stops)!;
    if (beatsGate(challenger, recommended)) recommended = challenger;
  }

  const sorted = [...bestByStrategy.values()].sort((a, b) => compareAcrossStrategies(ctx, a, b, timed));
  const selected: Candidate[] = sorted.slice(0, 4);
  if (!selected.includes(recommended)) {
    if (selected.length < 4) selected.push(recommended);
    else selected[selected.length - 1] = recommended;
  }
  if (selected.length > 0 && selected.every((candidate) => candidate.futureStops === selected[0]!.futureStops)) {
    const other = sorted.find((candidate) => candidate.futureStops !== selected[0]!.futureStops && !selected.includes(candidate));
    if (other) {
      let replaceIndex = selected.length - 1;
      if (selected[replaceIndex] === recommended) {
        for (let index = selected.length - 2; index >= 0; index--) {
          if (selected[index] !== recommended) {
            replaceIndex = index;
            break;
          }
        }
      }
      if (replaceIndex >= 0) selected[replaceIndex] = other;
    }
  }
  const rest = selected.filter((candidate) => candidate !== recommended).sort((a, b) => compareAcrossStrategies(ctx, a, b, timed));
  const ordered = [recommended, ...rest];

  let fastest = ordered[0]!;
  for (const candidate of ordered.slice(1)) {
    if (compareRawTime(candidate, fastest, timed) < 0) fastest = candidate;
  }
  let fewest = ordered[0]!;
  for (const candidate of ordered) {
    if (candidate.futureStops < fewest.futureStops
      || (candidate.futureStops === fewest.futureStops && compareRawTime(candidate, fewest, timed) < 0)) {
      fewest = candidate;
    }
  }

  const recommendedSeconds = recommended.projection.raceSeconds;
  return ordered.map((candidate) => {
    const tags: ("recommended" | "fastest" | "fewest-stops")[] = [];
    if (candidate === recommended) tags.push("recommended");
    if (candidate === fastest) tags.push("fastest");
    if (candidate === fewest) tags.push("fewest-stops");
    const raceSeconds = candidate.projection.raceSeconds;
    const deltaSeconds = recommendedSeconds == null || raceSeconds == null ? 0 : raceSeconds - recommendedSeconds;
    const stopWindows = computeStopWindows(ctx, candidate.setup, candidate.lengths, candidate.repairFlags, candidate.evaluation);
    return {
      stints: candidate.stints,
      conditionsSource: candidate.sources,
      projection: candidate.projection,
      deltaSeconds,
      label: candidate.label,
      tags,
      stopWindows,
      repairAtStop: candidate.repairFlags,
    };
  });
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
