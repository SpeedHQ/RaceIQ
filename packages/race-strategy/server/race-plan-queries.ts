import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Row, Transaction } from "@libsql/client";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import {
  RacePlanDerivedFromSchema,
  RacePlanInputSchema,
  RacePlanSchema,
  type RacePlan,
  type RacePlanInput,
  type RacePlanStint,
  type SetActiveRacePlanInput,
  RacePlanSummarySchema,
  type RacePlanSummary,
} from "../contracts/race-plan";
import { PlanProjectionSchema } from "../contracts/race-time-strategy";
import { StintSummarySchema } from "../contracts/strategy-schemas";
import { RacePlanBaselineSchema, type RacePlanWeather, type RacePlanBaseline } from "../contracts/race-plan";
import { aggregateRacePlanEvidence, classifyRacePlanWeather } from "../contracts/race-plan-evidence";
import type { MetricRate, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { client } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { isRecordingSession } from "@raceiq/backend-core/telemetry/live-pipeline";
import type { GameId } from "@raceiq/shared/games/ids";

export class RacePlanNotFoundError extends Error {}
export class RacePlanSourceNotFoundError extends Error {}
export class InvalidRacePlanSourceError extends Error {}
export class InvalidRacePlanError extends Error {}

export const RacePlanSaveSchema = RacePlanInputSchema.safeExtend({
  projection: PlanProjectionSchema.nullable().optional(),
  derivedFrom: RacePlanDerivedFromSchema.nullable().optional(),
}).strict();
export type RacePlanSaveInput = z.infer<typeof RacePlanSaveSchema>;

/** Coordinate with live capture without wrapping domain errors in Effect failures. */
async function racePlanTransaction<T>(operation: (tx: Transaction) => Promise<T>): Promise<T> {
  const result = await withDatabaseWrite(async () => {
    const tx = await client.transaction("write");
    try {
      const value = await operation(tx);
      await tx.commit();
      return { ok: true as const, value };
    } catch (error) {
      await tx.rollback();
      return { ok: false as const, error };
    } finally {
      await tx.close();
    }
  }, undefined, "race-plan.write");
  if (!result.ok) throw result.error;
  return result.value;
}

function parsePlan(payload: unknown): RacePlan {
  return RacePlanSchema.parse(JSON.parse(String(payload)));
}

type PlanStintInput = RacePlanInput["stints"][number];
type PlanSourceRef = NonNullable<PlanStintInput["sourceStints"]>[number];
type PlanScope = { gameId: string; carId: string; trackId: string };

export function sameCarAndTrack(gameId: unknown, carId: unknown, trackId: unknown, scope: PlanScope): boolean {
  return gameId === scope.gameId && carId === scope.carId && trackId === scope.trackId;
}

export function usableRate(rate: MetricRate | null | undefined, unit: MetricRate["unit"]): boolean {
  return rate != null && rate.value !== null && rate.value >= 0 && rate.eligibleLaps >= 1 && rate.unit === unit;
}

export function measuredRatesUsable(evidence: StintSummary, fuelUnit: StintSummary["fuelUnit"]): boolean {
  return usableRate(evidence.fuel, fuelUnit === "L" ? "L/lap" : "tankFraction/lap")
    && evidence.tires.every((rate) => usableRate(rate, "wearFraction/lap"));
}

function stintSourceRefs(stint: PlanStintInput): PlanSourceRef[] {
  if (stint.sourceStints) return stint.sourceStints;
  return stint.sourceSessionId !== null && stint.sourceStintId !== null
    ? [{ sessionId: stint.sourceSessionId, stintId: stint.sourceStintId }] : [];
}

function samePlanScope(previous: RacePlan, input: RacePlanInput): boolean {
  return (previous.weather ?? "any") === (input.weather ?? "any") && sameCarAndTrack(previous.gameId, previous.carId, previous.trackId, input)
    && previous.pi === input.pi && previous.fuelUnit === input.fuelUnit;
}

function sameStintSources(saved: RacePlanStint, stint: PlanStintInput): boolean {
  return JSON.stringify(saved.compounds) === JSON.stringify(stint.compounds)
    && JSON.stringify(saved.sourceStints ?? []) === JSON.stringify(stint.sourceStints ?? [])
    && saved.sourceSessionId === stint.sourceSessionId && saved.sourceStintId === stint.sourceStintId;
}

function priorStint(previous: RacePlan | undefined, input: RacePlanInput, stint: PlanStintInput): RacePlanStint | undefined {
  if (!previous || !samePlanScope(previous, input)) return undefined;
  return previous.stints.find((saved) => sameStintSources(saved, stint));
}

function sourceIdentityMatches(row: Row, evidence: StintSummary, ref: PlanSourceRef, input: RacePlanInput): boolean {
  return sameCarAndTrack(row.game_id, row.car_id, row.track_id, input) && sameCarAndTrack(evidence.gameId, evidence.carId, evidence.trackId, input)
    && evidence.sessionId === ref.sessionId && evidence.id === ref.stintId && evidence.driverKey === row.driver_key;
}

function sourceSealed(row: Row, evidence: StintSummary): boolean {
  return evidence.status === row.status && evidence.status !== "active" && evidence.endedAt !== null;
}

function sourceConfigurationMatches(evidence: StintSummary, input: RacePlanInput, stint: PlanStintInput): boolean {
  if (input.gameId === "fm-2023" && (input.pi === null || evidence.pi === null)) return false;
  return evidence.fuelUnit === input.fuelUnit && evidence.pi === input.pi
    && evidence.compounds.every((compound, index) => compound === stint.compounds[index]);
}

function parseSourceStint(payload: unknown): StintSummary {
  try { return StintSummarySchema.parse(JSON.parse(String(payload))); }
  catch { throw new InvalidRacePlanSourceError(); }
}

async function loadPlanSource(tx: Transaction, ref: PlanSourceRef, input: RacePlanInput, stint: PlanStintInput): Promise<StintSummary> {
  const aggregate = Boolean(stint.sourceStints);
  const result = await tx.execute({
    sql: `SELECT st.payload, st.driver_key, st.status, s.game_id, s.car_id, s.track_id, s.ownership
      FROM strategy_stints st JOIN sessions s ON s.id=st.session_id
      WHERE st.id=? AND st.session_id=? AND st.status IN ('completed','interrupted')
        AND (?=0 OR NOT EXISTS (SELECT 1 FROM live_captures c WHERE c.session_id=s.id)
          OR EXISTS (SELECT 1 FROM live_captures c WHERE c.session_id=s.id AND c.status='sealed'))`,
    args: [ref.stintId, ref.sessionId, aggregate ? 1 : 0],
  });
  const row = result.rows[0];
  if (!row || row.ownership !== "mine") throw new RacePlanSourceNotFoundError();
  const evidence = parseSourceStint(row.payload);
  if (aggregate && isRecordingSession(ref.sessionId)) throw new InvalidRacePlanSourceError();
  const usable = sourceIdentityMatches(row, evidence, ref, input) && sourceSealed(row, evidence)
    && sourceConfigurationMatches(evidence, input, stint)
    && (!aggregate || evidence.driverKey === "local-player" && measuredRatesUsable(evidence, input.fuelUnit));
  if (!usable) throw new InvalidRacePlanSourceError();
  return evidence;
}

async function resolveStint(tx: Transaction, input: RacePlanInput, stint: PlanStintInput, previous?: RacePlan): Promise<RacePlanStint> {
  const base = { ...stint, compounds: [...stint.compounds] as PlanStintInput["compounds"] };
  const refs = stintSourceRefs(stint);
  if (!refs.length) return { ...base, evidence: null, baseline: null };
  const prior = stint.sourceStints ? priorStint(previous, input, stint) : undefined;
  if (prior?.baseline) return { ...base, evidence: null, baseline: prior.baseline };
  const sources: StintSummary[] = [];
  for (const ref of refs) sources.push(await loadPlanSource(tx, ref, input, stint));
  if (!stint.sourceStints) return { ...base, evidence: sources[0]!, baseline: null };
  const baseline = aggregateRacePlanEvidence(sources, input.weather ?? "any");
  if (!baseline || baseline.sources.length !== sources.length) throw new InvalidRacePlanSourceError();
  return { ...base, evidence: null, baseline: RacePlanBaselineSchema.parse(baseline) };
}

async function resolveEvidence(tx: Transaction, input: RacePlanInput, previous?: RacePlan): Promise<RacePlanStint[]> {
  const output: RacePlanStint[] = [];
  for (const stint of input.stints) output.push(await resolveStint(tx, input, stint, previous));
  return output;
}

async function persist(tx: Transaction, id: string, input: RacePlanSaveInput, createdAt: string, updatedAt: string, previous?: RacePlan): Promise<RacePlan> {
  const stints = await resolveEvidence(tx, input, previous);
  const plan = RacePlanSchema.parse({ ...input, id, createdAt, updatedAt, stints });
  await tx.execute({
    sql: `INSERT INTO race_plans(id, game_id, car_id, track_id, pi, created_at, updated_at, payload, derived_from)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET game_id=excluded.game_id,car_id=excluded.car_id,
      track_id=excluded.track_id,pi=excluded.pi,updated_at=excluded.updated_at,payload=excluded.payload,
      derived_from=excluded.derived_from`,
    args: [id, plan.gameId, plan.carId, plan.trackId, plan.pi, createdAt, updatedAt, JSON.stringify(plan), plan.derivedFrom ? JSON.stringify(plan.derivedFrom) : null],
  });
  return plan;
}

function generationRowMatches(row: Row, evidence: StintSummary, input: PlanScope): boolean {
  return evidence.status !== "active" && evidence.status === row.status && evidence.endedAt !== null
    && evidence.sessionId === Number(row.session_id) && evidence.id === String(row.id) && evidence.driverKey === String(row.driver_key)
    && sameCarAndTrack(row.game_id, row.car_id, row.track_id, input) && sameCarAndTrack(evidence.gameId, evidence.carId, evidence.trackId, input);
}

function compatibilityKnown(evidence: StintSummary): boolean {
  if (evidence.gameId === "fm-2023" && evidence.pi === null) return false;
  return evidence.compounds.every((compound) => compound !== null) && evidence.compatibility.fuelSemanticVersion !== null
    && evidence.compatibility.tireSemanticVersions.every((version) => version !== null);
}

function lmuEnergyUsable(evidence: StintSummary): boolean {
  if (evidence.gameId !== "lmu") return true;
  return evidence.compatibility.virtualEnergySemanticVersion != null && usableRate(evidence.virtualEnergy, "energyFraction/lap");
}

function generationCandidate(row: Row, input: PlanScope & { weather: RacePlanWeather }): StintSummary | null {
  let evidence: StintSummary;
  try { evidence = StintSummarySchema.parse(JSON.parse(String(row.payload))); }
  catch { return null; /* malformed historical evidence is unavailable */ }
  const usable = generationRowMatches(row, evidence, input) && measuredRatesUsable(evidence, evidence.fuelUnit)
    && compatibilityKnown(evidence) && lmuEnergyUsable(evidence);
  if (!usable) return null;
  const category = classifyRacePlanWeather(evidence.compatibility.conditions.weather);
  return input.weather !== "any" && category !== input.weather ? null : evidence;
}

export async function getRacePlanGenerationEvidence(input: { gameId: string; carId: string; trackId: string; weather: RacePlanWeather }): Promise<RacePlanBaseline | null> {
  const tx = await client.transaction("read");
  try {
    const sessions = await tx.execute({
      sql: `SELECT s.id, s.created_at FROM sessions s WHERE s.game_id=? AND s.car_id=? AND s.track_id=? AND s.ownership='mine'
        AND (NOT EXISTS (SELECT 1 FROM live_captures c WHERE c.session_id=s.id)
          OR EXISTS (SELECT 1 FROM live_captures c WHERE c.session_id=s.id AND c.status='sealed'))
        ORDER BY s.created_at DESC,s.id DESC`,
      args: [input.gameId, input.carId, input.trackId],
    });
    const sessionIds = sessions.rows.filter((row) => !isRecordingSession(Number(row.id))).slice(0, 5).map((row) => Number(row.id));
    if (!sessionIds.length) return null;
    const result = await tx.execute({
      sql: `SELECT st.id, st.session_id, st.payload, st.driver_key, st.status, s.game_id, s.car_id, s.track_id
        FROM strategy_stints st JOIN sessions s ON s.id=st.session_id
        WHERE st.session_id IN (${sessionIds.map(() => "?").join(",")}) AND st.driver_key='local-player'
          AND st.status IN ('completed','interrupted')
        ORDER BY s.created_at DESC,s.id DESC,st.ordinal DESC,st.id ASC`,
      args: sessionIds,
    });
    const candidates: StintSummary[] = [];
    for (const row of result.rows) {
      const evidence = generationCandidate(row, input);
      if (!evidence) continue;
      candidates.push(evidence);
      if (candidates.length === 100) break;
    }
    return aggregateRacePlanEvidence(candidates, input.weather);
  } finally {
    tx.close();
  }
}

export async function listRacePlanSummaries(gameId: string): Promise<RacePlanSummary[]> {
  const parsedGameId = GameIdSchema.safeParse(gameId);
  if (!parsedGameId.success) throw new InvalidRacePlanError();
  const result = await client.execute({
    sql: `SELECT id, game_id, car_id, track_id, pi, created_at, updated_at, derived_from,
        json_extract(payload, '$.name') AS name,
        json_extract(payload, '$.totalLaps') AS total_laps,
        json_extract(payload, '$.weather') AS weather,
        json_array_length(payload, '$.stints') AS stint_count
      FROM race_plans WHERE game_id = ? ORDER BY updated_at DESC, id ASC`,
    args: [parsedGameId.data],
  });
  return result.rows.map((row) => RacePlanSummarySchema.parse({
    id: row.id,
    name: row.name,
    gameId: row.game_id,
    carId: row.car_id,
    trackId: row.track_id,
    pi: row.pi,
    totalLaps: row.total_laps,
    stintCount: row.stint_count,
    weather: row.weather ?? "any",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    derivedFrom: row.derived_from ? JSON.parse(String(row.derived_from)) : null,
  }));
}

export async function getRacePlan(id: string): Promise<RacePlan> {
  const result = await client.execute({ sql: "SELECT payload FROM race_plans WHERE id = ?", args: [id] });
  if (!result.rows.length) throw new RacePlanNotFoundError();
  return parsePlan(result.rows[0]!.payload);
}

export async function listRacePlans(gameId: string): Promise<RacePlan[]> {
  const parsedGameId = GameIdSchema.safeParse(gameId);
  if (!parsedGameId.success) throw new InvalidRacePlanError();
  const result = await client.execute({
    sql: "SELECT payload FROM race_plans WHERE game_id = ? ORDER BY updated_at DESC, id ASC",
    args: [parsedGameId.data],
  });
  return result.rows.map((row) => parsePlan(row.payload));
}

export async function createRacePlan(value: unknown): Promise<RacePlan> {
  const result = RacePlanSaveSchema.safeParse(value);
  if (!result.success) throw new InvalidRacePlanError();
  return racePlanTransaction(async (tx) => {
    const now = new Date().toISOString();
    return persist(tx, randomUUID(), result.data, now, now);
  });
}

export async function updateRacePlan(id: string, value: unknown): Promise<RacePlan> {
  const result = RacePlanSaveSchema.safeParse(value);
  if (!result.success) throw new InvalidRacePlanError();
  return racePlanTransaction(async (tx) => {
    const existing = await tx.execute({ sql: "SELECT created_at, game_id, car_id, track_id, payload FROM race_plans WHERE id = ?", args: [id] });
    if (!existing.rows.length) throw new RacePlanNotFoundError();
    const row = existing.rows[0];
    const previous = parsePlan(row.payload);
    if (row.game_id !== result.data.gameId || row.car_id !== result.data.carId || row.track_id !== result.data.trackId) {
      await tx.execute({ sql: "DELETE FROM active_race_plans WHERE plan_id = ?", args: [id] });
    }
    return persist(tx, id, result.data, String(row.created_at), new Date().toISOString(), previous);
  });
}

export async function deleteRacePlan(id: string): Promise<{ deleted: true; gameId: GameId } | null> {
  return racePlanTransaction(async (tx) => {
    const existing = await tx.execute({ sql: "SELECT game_id FROM race_plans WHERE id = ?", args: [id] });
    if (!existing.rows.length) return null;
    await tx.execute({ sql: "DELETE FROM race_plans WHERE id = ?", args: [id] });
    await tx.execute({ sql: "DELETE FROM active_race_plans WHERE plan_id = ?", args: [id] });
    return { deleted: true as const, gameId: GameIdSchema.parse(existing.rows[0]!.game_id) };
  });
}

export async function getActiveRacePlans(): Promise<RacePlan[]> {
  const result = await client.execute({
    sql: "SELECT p.payload FROM active_race_plans a JOIN race_plans p ON p.id = a.plan_id ORDER BY a.game_id, a.car_id, a.track_id",
  });
  return result.rows.map((row) => parsePlan(row.payload));
}

export async function setActiveRacePlan(input: SetActiveRacePlanInput): Promise<RacePlan | null> {
  return racePlanTransaction(async (tx) => {
    let plan: RacePlan | null = null;
    if (input.planId !== null) {
      const result = await tx.execute({ sql: "SELECT payload, game_id, car_id, track_id FROM race_plans WHERE id = ?", args: [input.planId] });
      if (!result.rows.length) throw new RacePlanNotFoundError();
      const row = result.rows[0];
      if (row.game_id !== input.gameId || row.car_id !== input.carId || row.track_id !== input.trackId) throw new InvalidRacePlanError();
      plan = parsePlan(row.payload);
    }
    if (input.planId === null) {
      await tx.execute({ sql: "DELETE FROM active_race_plans WHERE game_id = ? AND car_id = ? AND track_id = ?", args: [input.gameId, input.carId, input.trackId] });
      return null;
    }
    await tx.execute({
      sql: "INSERT INTO active_race_plans(game_id, car_id, track_id, plan_id) VALUES(?, ?, ?, ?) ON CONFLICT(game_id, car_id, track_id) DO UPDATE SET plan_id=excluded.plan_id",
      args: [input.gameId, input.carId, input.trackId, input.planId],
    });
    return plan;
  });
}
