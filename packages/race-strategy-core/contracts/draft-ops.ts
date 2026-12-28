import { z } from "zod";
import { estimateRaceLaps, RacePlanGenerationSchema, RacePlanWeatherSchema, type RacePlanBaseline, type RacePlanGeneration, type RacePlanInput, type RacePlanStintInput } from "@raceiq/shared/racing/strategy/race-plan";
import { validRaceLength, validStints } from "./plan-validation";

type Compounds = RacePlanStintInput["compounds"];
const compoundsSchema = z.tuple([z.string().nullable(), z.string().nullable(), z.string().nullable(), z.string().nullable()]);

export const DraftOpSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("applySimulation"), simulationId: z.string().min(1).max(100) }).strict(),
  z.object({
    op: z.literal("setGeneration"),
    generation: z.object({
      fuelCapacity: z.number().positive().optional(),
      fuelReserve: z.number().nonnegative().optional(),
      energyReserveFraction: z.number().min(0).lt(1).optional(),
      safetyMarginFraction: z.number().min(0).max(0.5).optional(),
    }).strict(),
    regenerate: z.boolean().optional(),
  }).strict(),
  z.object({ op: z.literal("setTotalLaps"), totalLaps: z.number().int().min(1).max(10_000) }).strict(),
  z.object({ op: z.literal("setDuration"), durationSeconds: z.number().positive().max(604_800), averageLapSeconds: z.number().positive().max(86_400).optional() }).strict(),
  z.object({ op: z.literal("setWeather"), weather: RacePlanWeatherSchema }).strict(),
  z.object({
    op: z.literal("setStint"),
    index: z.number().int().min(0).max(99),
    endLap: z.number().int().min(1).max(10_000).optional(),
    startFuel: z.number().nonnegative().nullable().optional(),
    compounds: compoundsSchema.optional(),
    changeTires: z.boolean().optional(),
  }).strict(),
  z.object({ op: z.literal("insertStop"), atLap: z.number().int().min(1).max(10_000) }).strict(),
  z.object({ op: z.literal("removeStop"), stopIndex: z.number().int().min(1).max(99) }).strict(),
  z.object({ op: z.literal("setNotes"), notes: z.string().max(4_000) }).strict(),
]);
export type DraftOp = z.infer<typeof DraftOpSchema>;

export interface DraftSimulation { generation: RacePlanGeneration; totalLaps: number; stints: RacePlanStintInput[]; baseline: RacePlanBaseline }
type SimulationFailureReason = "infeasible" | "evidence-unavailable" | "invalid-input";
interface SimulationFailure { ok: false; reason: SimulationFailureReason; message: string }
export type SimulationResult = ({ ok: true } & DraftSimulation) | SimulationFailure;

export interface DraftOpContext {
  simulation(id: string): DraftSimulation | undefined;
  regenerate(draft: RacePlanInput, generation: RacePlanGeneration): Promise<SimulationResult>;
}

export interface DraftChange { path: string; from: unknown; to: unknown }
type DraftOpsFailureReason = "invalid-op" | "infeasible" | "evidence-unavailable" | "unknown-simulation";
export type DraftOpsResult =
  | { ok: true; draft: RacePlanInput; changes: DraftChange[]; baselines: RacePlanBaseline[] }
  | { ok: false; opIndex: number | null; reason: DraftOpsFailureReason; message: string };

export function emptyStint(endLap: number): RacePlanStintInput {
  return { endLap, startFuel: null, compounds: [null, null, null, null], sourceSessionId: null, sourceStintId: null };
}

export function withFinalEnd(stints: RacePlanStintInput[], totalLaps: number): RacePlanStintInput[] {
  return stints.map((stint, index) => index === stints.length - 1 ? { ...stint, endLap: totalLaps } : stint);
}

export function withChangeTires(stints: RacePlanStintInput[], index: number, change: boolean): RacePlanStintInput[] {
  return stints.map((stint, row) => {
    if (row !== index) return stint;
    const { changeTires: _changeTires, ...rest } = stint;
    return change ? rest : { ...rest, changeTires: false, sourceSessionId: null, sourceStintId: null, sourceStints: undefined };
  });
}

/** A stint that keeps its tires mirrors the previous stint's compounds; the first stint has no tire change to record. */
export function withCarriedCompounds<T extends RacePlanInput>(draft: T): T {
  let changed = false;
  const stints: RacePlanStintInput[] = [];
  draft.stints.forEach((stint, index) => {
    const previous = stints[index - 1];
    if (index === 0 && stint.changeTires !== undefined) {
      const { changeTires: _changeTires, ...rest } = stint;
      stints.push(rest);
      changed = true;
    } else if (previous && stint.changeTires === false && stint.compounds.some((compound, slot) => compound !== previous.compounds[slot])) {
      stints.push({ ...stint, compounds: [...previous.compounds] as Compounds });
      changed = true;
    } else stints.push(stint);
  });
  return changed ? { ...draft, stints } : draft;
}

class OpError extends Error {
  readonly reason: DraftOpsFailureReason;
  constructor(reason: DraftOpsFailureReason, message: string) {
    super(message);
    this.reason = reason;
  }
}

function invalid(message: string): never {
  throw new OpError("invalid-op", message);
}

function checkFuel(draft: RacePlanInput, value: number | null | undefined, label: string) {
  if (value != null && draft.fuelUnit === "tankFraction" && value > 1) invalid(`${label} is a tank fraction and must be at most 1`);
}

function applySimulation(draft: RacePlanInput, simulation: DraftSimulation, baselines: RacePlanBaseline[]): RacePlanInput {
  baselines.push(simulation.baseline);
  return { ...draft, generation: simulation.generation, totalLaps: simulation.totalLaps, stints: simulation.stints };
}

async function setGeneration(draft: RacePlanInput, op: Extract<DraftOp, { op: "setGeneration" }>, context: DraftOpContext, baselines: RacePlanBaseline[]): Promise<RacePlanInput> {
  const parsed = RacePlanGenerationSchema.safeParse({ ...draft.generation, ...op.generation });
  if (!parsed.success) invalid("Generation needs fuelCapacity, fuelReserve below capacity and energyReserveFraction");
  checkFuel(draft, parsed.data.fuelCapacity, "fuelCapacity");
  if (op.regenerate === false) return { ...draft, generation: parsed.data };
  const result = await context.regenerate(draft, parsed.data);
  if (!result.ok) throw new OpError(result.reason === "invalid-input" ? "invalid-op" : result.reason, result.message);
  return applySimulation(draft, result, baselines);
}

function setDuration(draft: RacePlanInput, op: Extract<DraftOp, { op: "setDuration" }>): RacePlanInput {
  const length = draft.raceLength;
  const averageLapSeconds = op.averageLapSeconds ?? (length?.mode === "time" ? length.averageLapSeconds : null);
  if (averageLapSeconds == null) invalid("averageLapSeconds is required when switching a lap-count race to a timed race");
  const totalLaps = estimateRaceLaps(op.durationSeconds, averageLapSeconds);
  if (totalLaps == null) invalid("Duration and average lap time do not give a race of 1 to 10000 laps");
  return { ...draft, raceLength: { mode: "time", durationSeconds: op.durationSeconds, averageLapSeconds }, totalLaps, stints: withFinalEnd(draft.stints, totalLaps) };
}

function setStint(draft: RacePlanInput, op: Extract<DraftOp, { op: "setStint" }>): RacePlanInput {
  const current = draft.stints[op.index];
  if (!current) invalid(`Stint index ${op.index} does not exist; the plan has ${draft.stints.length} stints`);
  if (op.changeTires !== undefined && op.index === 0) invalid("The first stint has no tire change");
  checkFuel(draft, op.startFuel, "startFuel");
  let stints = draft.stints.map((stint, row) => row === op.index ? {
    ...stint,
    ...(op.endLap === undefined ? {} : { endLap: op.endLap }),
    ...(op.startFuel === undefined ? {} : { startFuel: op.startFuel }),
    ...(op.compounds === undefined ? {} : { compounds: op.compounds }),
  } : stint);
  if (op.changeTires !== undefined) stints = withChangeTires(stints, op.index, op.changeTires);
  return { ...draft, stints };
}

function insertStop(draft: RacePlanInput, atLap: number): RacePlanInput {
  const index = draft.stints.findIndex((stint, row) => atLap > (draft.stints[row - 1]?.endLap ?? 0) && atLap < stint.endLap);
  if (index < 0) invalid(`Lap ${atLap} is not inside a stint; a stop must split a stint before its last lap`);
  if (draft.stints.length >= 100) invalid("A plan has at most 100 stints");
  const stint = draft.stints[index]!;
  const next: RacePlanStintInput = { ...emptyStint(stint.endLap), compounds: [...stint.compounds] as Compounds };
  return { ...draft, stints: [...draft.stints.slice(0, index), { ...stint, endLap: atLap }, next, ...draft.stints.slice(index + 1)] };
}

function removeStop(draft: RacePlanInput, stopIndex: number): RacePlanInput {
  if (stopIndex >= draft.stints.length) invalid(`Stop ${stopIndex} does not exist; the plan has ${draft.stints.length - 1} stops`);
  const merged = { ...draft.stints[stopIndex - 1]!, endLap: draft.stints[stopIndex]!.endLap };
  return { ...draft, stints: [...draft.stints.slice(0, stopIndex - 1), merged, ...draft.stints.slice(stopIndex + 1)] };
}

async function applyOp(draft: RacePlanInput, op: DraftOp, context: DraftOpContext, baselines: RacePlanBaseline[]): Promise<RacePlanInput> {
  switch (op.op) {
    case "applySimulation": {
      const simulation = context.simulation(op.simulationId);
      if (!simulation) throw new OpError("unknown-simulation", "Unknown simulationId; run simulate_plan in this turn first");
      return applySimulation(draft, simulation, baselines);
    }
    case "setGeneration": return setGeneration(draft, op, context, baselines);
    case "setTotalLaps":
      if (draft.raceLength?.mode === "time") invalid("Timed races derive total laps from duration; use setDuration");
      return { ...draft, totalLaps: op.totalLaps, stints: withFinalEnd(draft.stints, op.totalLaps) };
    case "setDuration": return setDuration(draft, op);
    case "setWeather": return { ...draft, weather: op.weather };
    case "setStint": return setStint(draft, op);
    case "insertStop": return insertStop(draft, op.atLap);
    case "removeStop": return removeStop(draft, op.stopIndex);
    case "setNotes": return { ...draft, notes: op.notes };
  }
}

/** Applies every op in order or none: a failed op or an invalid final layout leaves the draft unchanged. */
export async function applyDraftOps(draft: RacePlanInput, ops: readonly DraftOp[], context: DraftOpContext): Promise<DraftOpsResult> {
  const baselines: RacePlanBaseline[] = [];
  let next = draft;
  for (const [index, op] of ops.entries()) {
    try {
      next = await applyOp(next, op, context, baselines);
    } catch (error) {
      if (error instanceof OpError) return { ok: false, opIndex: index, reason: error.reason, message: error.message };
      throw error;
    }
  }
  next = withCarriedCompounds(next);
  if (!validRaceLength(next) || !validStints(next)) {
    return { ok: false, opIndex: null, reason: "invalid-op", message: "Resulting stints must end on increasing laps, the last at total laps, with valid start fuel" };
  }
  return { ok: true, draft: next, changes: draftChanges(draft, next), baselines };
}

const GENERATION_KEYS = ["fuelCapacity", "fuelReserve", "energyReserveFraction", "safetyMarginFraction"] as const;
const STINT_KEYS = ["endLap", "startFuel", "compounds", "changeTires", "sources"] as const;
type StintKey = typeof STINT_KEYS[number];

function stintValue(stint: RacePlanStintInput, key: StintKey): unknown {
  if (key === "changeTires") return stint.changeTires ?? true;
  if (key === "sources") return { sourceSessionId: stint.sourceSessionId, sourceStintId: stint.sourceStintId, sourceStints: stint.sourceStints ?? null };
  return stint[key];
}

function same(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

/** Field-level differences keyed by planner field paths; a changed stint count replaces `stints` whole. */
export function draftChanges(before: RacePlanInput, after: RacePlanInput): DraftChange[] {
  const changes: DraftChange[] = [];
  const compare = (path: string, from: unknown, to: unknown) => { if (!same(from, to)) changes.push({ path, from, to }); };
  compare("totalLaps", before.totalLaps, after.totalLaps);
  compare("raceLength", before.raceLength, after.raceLength);
  compare("weather", before.weather, after.weather);
  compare("notes", before.notes, after.notes);
  for (const key of GENERATION_KEYS) compare(`generation.${key}`, before.generation?.[key] ?? null, after.generation?.[key] ?? null);
  if (before.stints.length !== after.stints.length) {
    compare("stints", before.stints, after.stints);
    return changes;
  }
  before.stints.forEach((stint, index) => {
    for (const key of STINT_KEYS) compare(`stints.${index}.${key}`, stintValue(stint, key), stintValue(after.stints[index]!, key));
  });
  return changes;
}

function readDraftPath(draft: RacePlanInput, path: string): unknown {
  const [head, second, third] = path.split(".");
  if (head === "generation") return draft.generation?.[second as typeof GENERATION_KEYS[number]] ?? null;
  if (head === "stints" && second !== undefined) {
    const stint = draft.stints[Number(second)];
    return stint ? stintValue(stint, third as StintKey) : undefined;
  }
  return draft[head as "totalLaps" | "raceLength" | "weather" | "notes" | "stints"];
}

/** True when every changed field currently holds the given side's value. */
export function draftHolds(draft: RacePlanInput, changes: readonly DraftChange[], side: "from" | "to") {
  return changes.every((change) => same(readDraftPath(draft, change.path), change[side]));
}

function withStintValue(stint: RacePlanStintInput, key: StintKey, value: unknown): RacePlanStintInput {
  if (key === "sources") {
    const sources = value as { sourceSessionId: number | null; sourceStintId: string | null; sourceStints: RacePlanStintInput["sourceStints"] | null };
    const { sourceStints: _sourceStints, ...rest } = stint;
    return { ...rest, sourceSessionId: sources.sourceSessionId, sourceStintId: sources.sourceStintId, ...(sources.sourceStints ? { sourceStints: sources.sourceStints } : {}) };
  }
  if (key === "changeTires") {
    const { changeTires: _changeTires, ...rest } = stint;
    return value === false ? { ...rest, changeTires: false } : rest;
  }
  return { ...stint, [key]: value };
}

function writeGenerationValue(generation: Record<string, unknown>, key: string, value: unknown): void {
  if (value == null) delete generation[key];
  else generation[key] = value;
}

function writeStintChange<T extends RacePlanInput>(draft: T, index: number, key: StintKey, value: unknown): T {
  const stint = draft.stints[index];
  if (!stint) return draft;
  return { ...draft, stints: draft.stints.map((row, rowIndex) => rowIndex === index ? withStintValue(row, key, value) : row) };
}

/** Writes one side of each change onto a draft, so undo and late apply touch only the strategist's fields. */
export function writeDraftChanges<T extends RacePlanInput>(draft: T, changes: readonly DraftChange[], side: "from" | "to"): T {
  let next: T = draft;
  const generation: Record<string, unknown> = { ...next.generation };
  let generationTouched = false;
  for (const change of changes) {
    const value = change[side];
    const [head, second, third] = change.path.split(".");
    if (head === "generation") {
      generationTouched = true;
      writeGenerationValue(generation, second!, value);
    } else if (head === "stints" && second !== undefined) {
      next = writeStintChange(next, Number(second), third as StintKey, value);
    } else {
      next = { ...next, [head!]: value };
    }
  }
  if (generationTouched) next = { ...next, generation: generation.fuelCapacity == null ? null : generation as RacePlanGeneration };
  return next;
}
