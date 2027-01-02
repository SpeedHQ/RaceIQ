import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { randomUUID } from "node:crypto";
import type { Transaction } from "@libsql/client";
import { client } from "@raceiq/db";
import { getTireThresholdOverrides, loadSettings } from "@raceiq/runtime-config/settings";
import type { GameId } from "@raceiq/shared/games/ids";
import { raceSessionKind, raceTimeLeftSeconds, raceTotalLaps } from "@raceiq/shared/racing/live/race-time-left";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { AUTO_PLAN_LOCK_LAPS, QUICK_PLAN_DEFAULTS, type AutoRacePlanStatus } from "@raceiq/shared/racing/strategy/auto-race-plan";
import { generateRacePlanStints } from "../contracts/generate-race-plan";
import { optimizeRacePlanResult, type OptimizeRacePlanInput } from "../contracts/optimize-race-plan";
import {
  estimateRaceLaps,
  RacePlanGenerationSchema,
  RacePlanSchema,
  type RacePlan,
  type RacePlanGenerationReadiness,
  type RacePlanInput,
  type RacePlanWeather,
} from "@raceiq/shared/racing/strategy/race-plan";
import { defaultMinPitStops } from "../contracts/race-rules";
import type { WetnessBucket } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { TRACK_LIMITS_REASON } from "@raceiq/shared/racing/lap-classification";
import { getPaceEvidence } from "./pace-evidence";
import { enrichPlanSources } from "./plan-sources";
import { getRacePlanGenerationReport } from "./race-plan-queries";
import { getSessionForecast } from "./weather-forecast";

export const AUTO_PLAN_DRIVER_KEY = "local-player";

export interface StoredAutoPlan {
  status: AutoRacePlanStatus;
  autoPlanId: string | null;
  firstStopEarliestLap: number | null;
}

interface AutoPlanSession {
  id: number;
  gameId: GameId;
  carId: string;
  trackId: string;
}

interface AutoPlanEvaluation {
  status: AutoRacePlanStatus;
  plan: RacePlan | null;
  firstStopEarliestLap: number | null;
}

const isAutoRacePlanOn = (): boolean => featureFlags().racePlanner && loadSettings().autoRacePlanEnabled;

export function supportsAutoRacePlan(gameId: GameId): boolean {
  return gameId === "ac-evo";
}

function emptyStatus(state: AutoRacePlanStatus["state"], reason: AutoRacePlanStatus["reason"], extra: Partial<AutoRacePlanStatus> = {}): AutoRacePlanStatus {
  return {
    state,
    reason,
    missing: [],
    measuredLaps: { fuel: 0, tires: 0 },
    lockAtMeasuredLaps: AUTO_PLAN_LOCK_LAPS,
    planId: null,
    generatedLap: null,
    ...extra,
  };
}

function weatherFor(wetness: WetnessBucket): RacePlanWeather {
  if (wetness === "dry") return "dry";
  if (wetness === "wet" || wetness === "very-wet") return "wet";
  return "any";
}

function measuredLaps(readiness: RacePlanGenerationReadiness): AutoRacePlanStatus["measuredLaps"] {
  return { fuel: readiness.fuelLaps, tires: readiness.tireLaps };
}

interface CompletedRaceLaps {
  totalSeconds: number;
  shortestLapSeconds: number | null;
}

async function completedRaceLaps({ id, gameId, carId, trackId }: AutoPlanSession): Promise<CompletedRaceLaps> {
  const result = await client.execute({
    sql: `SELECT (SELECT COALESCE(SUM(lap_time), 0) FROM laps WHERE session_id = ?) AS total, MIN(seconds) AS shortest FROM (
      SELECT lap_time AS seconds FROM laps WHERE session_id = ? AND COALESCE(invalid_reason, ?) = ?
      UNION ALL SELECT lap_seconds FROM lap_conditions WHERE valid = 1 AND game_id = ? AND car_id = ? AND track_id = ?
    ) WHERE seconds > 0`,
    args: [id, id, TRACK_LIMITS_REASON, TRACK_LIMITS_REASON, gameId, carId, trackId],
  });
  const total = Number(result.rows[0]?.total ?? 0);
  const shortest = Number(result.rows[0]?.shortest);
  return { totalSeconds: Number.isFinite(total) ? total : 0, shortestLapSeconds: Number.isFinite(shortest) && shortest > 0 ? shortest : null };
}

function autoPlanName(trackName: string, totalLaps: number): string {
  const suffix = ` · ${totalLaps} laps · Auto`;
  return `${trackName.trim().slice(0, 120 - suffix.length)}${suffix}`;
}

async function evaluateAutoRacePlan(
  session: AutoPlanSession,
  packet: TelemetryPacket | undefined,
  lap: number,
  options: { wetness: WetnessBucket; existing: RacePlan | null },
): Promise<AutoPlanEvaluation> {
  const none = (status: AutoRacePlanStatus): AutoPlanEvaluation => ({ status, plan: null, firstStopEarliestLap: null });
  if (!supportsAutoRacePlan(session.gameId)) return none(emptyStatus("unavailable", "game"));
  if (!isAutoRacePlanOn()) return none(emptyStatus("disabled", null));
  if (packet && raceSessionKind(packet) !== "race") return none(emptyStatus("unavailable", "not-race"));
  if (!packet) return none(emptyStatus("waiting", "race-length"));

  const weather = weatherFor(options.wetness);
  const { baseline, readiness } = await getRacePlanGenerationReport({
    gameId: session.gameId, carId: session.carId, trackId: session.trackId, weather, liveSessionId: session.id, fuelOnly: true,
  });
  const measured = measuredLaps(readiness);
  const waiting = (reason: "race-length" | "capacity" | "evidence", missing: AutoRacePlanStatus["missing"] = []) =>
    none(emptyStatus("waiting", reason, { missing, measuredLaps: measured }));

  const acEvo = packet.acc?.acEvo;
  const timeLeft = raceTimeLeftSeconds(packet);
  const totalLapsLive = raceTotalLaps(packet);
  const lapRace = !acEvo?.isTimedRace && totalLapsLive != null;
  if (!lapRace && timeLeft == null) return waiting("race-length");

  const capacityLiters = packet.FuelCapacity;
  if (capacityLiters == null || !Number.isFinite(capacityLiters) || capacityLiters <= 0) return waiting("capacity");

  const timed = !lapRace;
  const completed = timed ? await completedRaceLaps(session) : null;
  // The shortest whole lap here, also from earlier sessions, overestimates the lap count, so fuel errs high.
  const averageLapSeconds = baseline?.averageLapSeconds ?? completed?.shortestLapSeconds ?? null;
  const blocking = readiness.missing.filter((entry) => entry !== "pace" || (timed && averageLapSeconds == null));
  if (!baseline || blocking.length > 0) return waiting("evidence", readiness.missing);

  const failed = (reason: "invalid-pit-stop-limits" | "limit-cannot-be-met" | "no-feasible-plan") =>
    none(emptyStatus("failed", reason, { measuredLaps: measured }));

  let raceLength: RacePlanInput["raceLength"];
  let totalLaps: number;
  if (lapRace) {
    raceLength = { mode: "laps" };
    totalLaps = totalLapsLive!;
  } else {
    if (averageLapSeconds == null) return waiting("evidence", readiness.missing.includes("pace") ? readiness.missing : [...readiness.missing, "pace"]);
    const durationSeconds = timeLeft! + completed!.totalSeconds;
    const estimated = estimateRaceLaps(durationSeconds, averageLapSeconds);
    if (estimated == null) return waiting("race-length");
    raceLength = { mode: "time", durationSeconds, averageLapSeconds };
    totalLaps = estimated;
  }

  const fractional = baseline.fuelUnit === "tankFraction";
  const generation = RacePlanGenerationSchema.safeParse({
    fuelCapacity: fractional ? 1 : capacityLiters,
    fuelReserve: QUICK_PLAN_DEFAULTS.fuelReserve,
    energyReserveFraction: QUICK_PLAN_DEFAULTS.energyReservePercent / 100,
    safetyMarginFraction: QUICK_PLAN_DEFAULTS.safetyMarginPercent / 100,
  });
  if (!generation.success) return failed("no-feasible-plan");
  const thresholds = (compound: string) => getTireThresholds(getTireThresholdOverrides(), session.gameId, compound);
  const stints = generateRacePlanStints(baseline, totalLaps, generation.data.fuelCapacity, generation.data.fuelReserve, thresholds, generation.data.energyReserveFraction, generation.data.safetyMarginFraction);
  if (!stints) return failed("no-feasible-plan");

  const trackName = packet.acEvoIdentity?.trackName?.trim() || session.trackId;
  const input: RacePlanInput = {
    name: autoPlanName(trackName, totalLaps),
    gameId: session.gameId,
    carId: session.carId,
    trackId: session.trackId,
    pi: baseline.pi,
    totalLaps,
    raceLength,
    fuelUnit: baseline.fuelUnit,
    weather,
    notes: "",
    generation: generation.data,
    minPitStops: defaultMinPitStops(session.gameId, totalLaps),
    stints,
  };
  const evidence = await getPaceEvidence({ gameId: session.gameId, carId: session.carId, trackId: session.trackId, pi: baseline.pi }, { sessionId: session.id });
  const raceSeconds = raceLength.mode === "time" ? raceLength.durationSeconds : null;
  const forecast = getSessionForecast(session.id, raceSeconds);
  const optimizeInput: OptimizeRacePlanInput = { ...input, baseline };
  const result = optimizeRacePlanResult(optimizeInput, { ...evidence, baseline }, thresholds, forecast);
  if (!result.ok) return failed(result.error.code);
  const option = result.plans.find((candidate) => candidate.tags.includes("recommended")) ?? result.plans[0];
  if (!option) return failed("no-feasible-plan");

  const chosen = enrichPlanSources(option, baseline);
  const now = new Date().toISOString();
  const id = options.existing?.id ?? randomUUID();
  const plan = RacePlanSchema.parse({
    ...input,
    id,
    createdAt: options.existing?.createdAt ?? now,
    updatedAt: now,
    stints: chosen.stints.map((stint) => ({ ...stint, evidence: null, baseline: stint.sourceStints ? baseline : null })),
    projection: chosen.projection,
    derivedFrom: null,
    origin: "auto",
  });
  const locked = measured.fuel >= AUTO_PLAN_LOCK_LAPS && measured.tires >= AUTO_PLAN_LOCK_LAPS;
  return {
    status: emptyStatus(locked ? "locked" : "provisional", null, { measuredLaps: measured, planId: id, generatedLap: lap }),
    plan,
    firstStopEarliestLap: chosen.stopWindows[0]?.earliest ?? null,
  };
}

interface AutoPlanLapArgs {
  session: AutoPlanSession;
  lap: number;
  packet: TelemetryPacket | undefined;
  wetness: WetnessBucket;
  sessionPlan: RacePlan | null;
  stored: StoredAutoPlan | null;
  pitVisitSeen: boolean;
}

interface AutoPlanLapResult {
  stored: StoredAutoPlan | null;
  plan: RacePlan | null;
  created: boolean;
}

function locked(stored: StoredAutoPlan): StoredAutoPlan {
  return { ...stored, status: { ...stored.status, state: "locked" } };
}

/** Runs once per completed lap, inside the per-session lap queue, after the driver's plan was captured. */
export async function advanceAutoRacePlan(args: AutoPlanLapArgs): Promise<AutoPlanLapResult> {
  const { session, lap, packet, wetness, sessionPlan, stored, pitVisitSeen } = args;
  if (sessionPlan && sessionPlan.origin !== "auto") return { stored, plan: null, created: false };
  if (sessionPlan && stored) {
    if (stored.status.state === "locked" || sessionPlan.id !== stored.autoPlanId) return { stored: locked(stored), plan: null, created: false };
    const windowReached = stored.firstStopEarliestLap != null && lap >= stored.firstStopEarliestLap;
    if (pitVisitSeen || windowReached || !isAutoRacePlanOn()) return { stored: locked(stored), plan: null, created: false };
    const next = await evaluateAutoRacePlan(session, packet, lap, { wetness, existing: sessionPlan });
    if (!next.plan) return { stored, plan: null, created: false };
    return {
      stored: { status: next.status, autoPlanId: next.plan.id, firstStopEarliestLap: next.firstStopEarliestLap },
      plan: next.plan,
      created: false,
    };
  }
  if (sessionPlan) return { stored: null, plan: null, created: false };
  const next = await evaluateAutoRacePlan(session, packet, lap, { wetness, existing: null });
  if (!next.plan) return { stored: { status: next.status, autoPlanId: null, firstStopEarliestLap: null }, plan: null, created: false };
  const status = pitVisitSeen ? { ...next.status, state: "locked" as const } : next.status;
  return { stored: { status, autoPlanId: next.plan.id, firstStopEarliestLap: next.firstStopEarliestLap }, plan: next.plan, created: true };
}

/** Writes the automatic plan and the session link without touching `active_race_plans`. Returns false when a driver kept the plan meanwhile. */
export async function saveAutoPlanInTransaction(tx: Transaction, sessionId: number, plan: RacePlan, created: boolean, now: string): Promise<boolean> {
  const payload = JSON.stringify(plan);
  if (created) {
    await tx.execute({
      sql: `INSERT INTO race_plans(id, game_id, car_id, track_id, pi, created_at, updated_at, payload, derived_from) VALUES(?,?,?,?,?,?,?,?,NULL)`,
      args: [plan.id, plan.gameId, plan.carId, plan.trackId, plan.pi, plan.createdAt, plan.updatedAt, payload],
    });
    const linked = await tx.execute({
      sql: `INSERT INTO session_race_plans(session_id, plan_id, driver_key, captured_at, payload) VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO NOTHING`,
      args: [sessionId, plan.id, AUTO_PLAN_DRIVER_KEY, now, payload],
    });
    if (linked.rowsAffected === 0) {
      await tx.execute({ sql: "DELETE FROM race_plans WHERE id = ?", args: [plan.id] });
      return false;
    }
    await pruneOrphanAutoPlans(tx);
    return true;
  }
  const updated = await tx.execute({
    sql: "UPDATE race_plans SET updated_at = ?, payload = ? WHERE id = ? AND json_extract(payload, '$.origin') = 'auto'",
    args: [plan.updatedAt, payload, plan.id],
  });
  if (updated.rowsAffected === 0) return false;
  const linked = await tx.execute({ sql: "UPDATE session_race_plans SET captured_at = ?, payload = ? WHERE session_id = ? AND plan_id = ?", args: [now, payload, sessionId, plan.id] });
  return linked.rowsAffected > 0;
}

async function pruneOrphanAutoPlans(executor: Pick<Transaction, "execute">): Promise<void> {
  await executor.execute({
    sql: `DELETE FROM race_plans WHERE json_extract(payload, '$.origin') = 'auto'
      AND id NOT IN (SELECT plan_id FROM session_race_plans)
      AND id NOT IN (SELECT plan_id FROM race_plan_executions)
      AND id NOT IN (SELECT original_plan_id FROM race_plan_executions)`,
  });
}

interface AutoPlanSnapshotArgs {
  live: boolean;
  session: AutoPlanSession;
  sessionPlan: RacePlan | null;
  stored: StoredAutoPlan | null;
}

/** Status shown in the strategy snapshot. Null when the snapshot has no live session or the session started with a driver plan. */
export async function autoPlanSnapshotStatus(args: AutoPlanSnapshotArgs): Promise<AutoRacePlanStatus | null> {
  const { live, session, sessionPlan, stored } = args;
  if (!live) return null;
  if (sessionPlan) {
    if (sessionPlan.origin === "auto") {
      const base = stored?.status ?? emptyStatus("locked", null);
      return { ...base, state: base.state === "provisional" ? "provisional" : "locked", reason: null, missing: [], planId: sessionPlan.id };
    }
    const autoId = stored?.autoPlanId ?? null;
    if (!stored || autoId == null) return null;
    const kept = sessionPlan.id === autoId || sessionPlan.derivedFrom?.planId === autoId;
    return { ...stored.status, state: kept ? "kept" : "replaced", reason: null, missing: [], planId: sessionPlan.id };
  }
  if (!supportsAutoRacePlan(session.gameId)) return emptyStatus("unavailable", "game");
  if (!isAutoRacePlanOn()) return emptyStatus("disabled", null, stored ? { measuredLaps: stored.status.measuredLaps } : {});
  if (stored) return stored.status;
  const { readiness } = await getRacePlanGenerationReport({ gameId: session.gameId, carId: session.carId, trackId: session.trackId, weather: "any", liveSessionId: session.id, fuelOnly: true });
  return emptyStatus("waiting", "evidence", { missing: readiness.missing, measuredLaps: measuredLaps(readiness) });
}
