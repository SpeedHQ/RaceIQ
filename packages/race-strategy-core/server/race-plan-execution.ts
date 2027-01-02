import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { randomUUID } from "node:crypto";
import type { Transaction } from "@libsql/client";
import { client } from "@raceiq/db";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { getTireThresholdOverrides, loadSettings } from "@raceiq/runtime-config/settings";
import { GameIdSchema, type GameId } from "@raceiq/shared/games/ids";
import type { FourWheels } from "@raceiq/shared/racing/live/strategy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { isDrivenPaceLap, type LapClassification } from "@raceiq/shared/racing/lap-classification";
import { raceTimeLeftSeconds, raceTotalLaps } from "@raceiq/shared/racing/live/race-time-left";
import { cleanLapAverageFromLaps } from "@raceiq/shared/racing/live/clean-lap-average";
import { optimizeRacePlanResult, pitLossForService, planServiceRates, type OptimizeRacePlanInput, type OptimizeRacePlanResult, type OptimizeRacePlanState } from "../contracts/optimize-race-plan";
import {
  RacePlanInputSchema,
  RacePlanSchema,
  type RacePlan,
  type RacePlanInput,
  type RacePlanStintInput,
} from "@raceiq/shared/racing/strategy/race-plan";
import {
  compoundFeasibleForWetness,
  defaultMinPitStops,
  supportsRaceRefueling,
} from "../contracts/race-rules";
import type {
  DamageState,
  OffPlanReason,
  PaceEvidence,
  PitLaneEntry,
  PitStopRecord,
  RacePlanExecution,
  RaceStrategySnapshot,
  RankedPlan,
  StrategyEventPayload,
  TyreVerdict,
  WetnessBucket,
} from "@raceiq/shared/racing/strategy/race-time-strategy";
import { upcomingStopLaps } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { getSessionForecast } from "./weather-forecast";
import { getFittedCompoundEvidence, getPaceEvidence, invalidatePaceEvidence, paceModelLapSeconds } from "./pace-evidence";
import { savePitStopMeasurement } from "./lap-conditions-queries";
import { measurePitStop } from "./pit-stop-measurement";
import { getRacePlanGenerationEvidence, getRacePlan, RacePlanNotFoundError } from "./race-plan-queries";
import { publishRacePlansChanged } from "./race-plan-events";
import { wsManager } from "@raceiq/backend-core/runtime/websocket-manager";
import type { PitServiceEvidence } from "./strategy-context";
import { strategyPitState, tyresChanged } from "./strategy-context";
import { stationaryInLap } from "./lap-conditions-backfill";
import { getSessionRaceStrategy, loadActiveRacePlan } from "./session-race-plan-queries";
import { advanceAutoRacePlan, autoPlanSnapshotStatus, AUTO_PLAN_DRIVER_KEY, saveAutoPlanInTransaction, supportsAutoRacePlan, type StoredAutoPlan } from "./auto-race-plan";
import { advanceDamageTrack, lapDamage, repairAdvice, toDamageState, type DamageTrack } from "./damage-cost";
import type { EventExecutor as DbExecutor, PipelineEvent } from "@raceiq/event-pipeline";
import { detectStrategyEvents, pitStopDedupeKey, pitStopPayload, publishStrategyEvents, recordStrategyEvents, updateStrategyEventPayload, strategyChangeView, type PlanChange, type StrategyChangeView } from "./strategy-event-detection";

export class RacePlanExecutionConflictError extends Error {}

async function withDatabaseTransaction<T>(work: (tx: Transaction) => Promise<T>): Promise<T> {
  const tx = await client.transaction("write");
  try {
    const result = await work(tx);
    await tx.commit();
    return result;
  } catch (error) {
    await tx.rollback();
    throw error;
  } finally {
    tx.close();
  }
}

const EMPTY_WEAR: FourWheels<number | null> = [null, null, null, null];
const EMPTY_COMPOUNDS: FourWheels<string | null> = [null, null, null, null];

interface SnapshotCurrent {
  fuel: number | null;
  wear: FourWheels<number | null>;
  fittedCompounds: FourWheels<string | null>;
  tyreAgeLaps: FourWheels<number | null>;
  wetness: WetnessBucket;
  pitWindowIdealLap?: number | null;
}

interface StrategyStateJson {
  current?: SnapshotCurrent;
  pitStops?: PitStopRecord[];
  processedVisits?: number[];
  damage?: DamageTrack | null;
  damageState?: DamageState | null;
  changeView?: StrategyChangeView;
  auto?: StoredAutoPlan | null;
}

export interface LiveLapInput {
  sessionId: number;
  lapId: number;
  lapNumber: number;
  lapTime: number;
  valid: boolean;
  classification: LapClassification | null;
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
  packets: readonly TelemetryPacket[];
  fuelStart: number | null;
  fuelEnd: number | null;
  compounds: FourWheels<string | null>;
  wetness: WetnessBucket;
  wearEnd: FourWheels<number | null>;
  visits: PitServiceEvidence[];
  recordedAt: string;
}

interface ExecutionRow {
  planId: string;
  originalPlanId: string;
  planUpdatedAt: string;
  executionRevision: number;
  state: RacePlanExecution;
}

interface SessionInfo {
  id: number;
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
}

let activeLiveSessionId: number | null = null;
export function setActiveStrategySession(sessionId: number | null): void { activeLiveSessionId = sessionId; }
export function getActiveStrategySessionId(): number | null { return activeLiveSessionId; }

function parseExecutionRow(row: Record<string, unknown>): ExecutionRow {
  const state = JSON.parse(String(row.state)) as RacePlanExecution;
  return {
    planId: String(row.plan_id),
    originalPlanId: String(row.original_plan_id),
    planUpdatedAt: String(row.plan_updated_at),
    executionRevision: Number(row.execution_revision),
    state: { ...state, liveFinishLap: state.liveFinishLap ?? null },
  };
}

async function loadExecution(sessionId: number): Promise<ExecutionRow | null> {
  const result = await client.execute({ sql: "SELECT plan_id, original_plan_id, plan_updated_at, execution_revision, state FROM race_plan_executions WHERE session_id = ?", args: [sessionId] });
  const row = result.rows[0];
  return row ? parseExecutionRow(row as unknown as Record<string, unknown>) : null;
}

async function loadSession(sessionId: number): Promise<SessionInfo | null> {
  const result = await client.execute({ sql: "SELECT id, game_id, car_id, track_id FROM sessions WHERE id = ?", args: [sessionId] });
  const row = result.rows[0];
  if (!row) return null;
  const game = GameIdSchema.safeParse(row.game_id);
  if (!game.success) return null;
  const piRow = await client.execute({ sql: "SELECT pi FROM lap_conditions WHERE session_id = ? AND pi IS NOT NULL ORDER BY lap_id DESC LIMIT 1", args: [sessionId] });
  const pi = piRow.rows[0]?.pi == null ? null : Number(piRow.rows[0].pi);
  return { id: Number(row.id), gameId: game.data, carId: String(row.car_id), trackId: String(row.track_id), pi };
}

async function loadStateRow(sessionId: number, executor: DbExecutor = client): Promise<{ revision: number; lap: number; state: StrategyStateJson }> {
  const result = await executor.execute({ sql: "SELECT revision, lap, state FROM race_strategy_states WHERE session_id = ?", args: [sessionId] });
  const row = result.rows[0];
  if (!row) return { revision: 0, lap: 0, state: {} };
  let state: StrategyStateJson = {};
  try { state = JSON.parse(String(row.state)) as StrategyStateJson; } catch { state = {}; }
  return { revision: Number(row.revision), lap: Number(row.lap), state };
}

async function saveStateRow(sessionId: number, revision: number, lap: number, state: StrategyStateJson, updatedAt: string, executor: DbExecutor = client): Promise<void> {
  await executor.execute({
    sql: `INSERT INTO race_strategy_states(session_id, revision, lap, state, updated_at) VALUES(?,?,?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision, lap=excluded.lap, state=excluded.state, updated_at=excluded.updated_at`,
    args: [sessionId, revision, lap, JSON.stringify(state), updatedAt],
  });
}

/** Snapshots publish max(1, revision); clients drop same-session snapshots that do not advance it. */
async function advanceSnapshotRevision(sessionId: number, updatedAt: string, executor: DbExecutor): Promise<void> {
  const row = await loadStateRow(sessionId, executor);
  await saveStateRow(sessionId, Math.max(1, row.revision) + 1, row.lap, row.state, updatedAt, executor);
}

async function loadPitLaneEntries(sessionId: number): Promise<PitLaneEntry[]> {
  const result = await client.execute({
    sql: "SELECT lap, kind, stationary_seconds, loss_seconds, stop_ordinal, penalty_seconds FROM pit_lane_entries WHERE session_id = ? ORDER BY lap ASC",
    args: [sessionId],
  });
  return result.rows.map((row) => ({
    lap: Number(row.lap),
    kind: String(row.kind) as PitLaneEntry["kind"],
    stationarySeconds: Number(row.stationary_seconds),
    lossSeconds: row.loss_seconds == null ? null : Number(row.loss_seconds),
    stopOrdinal: row.stop_ordinal == null ? null : Number(row.stop_ordinal),
    ...(row.penalty_seconds == null ? {} : { penaltySeconds: Number(row.penalty_seconds) }),
  }));
}

async function savePitLaneEntry(sessionId: number, info: SessionInfo, entry: PitLaneEntry, recordedAt: string): Promise<void> {
  await withDatabaseWrite(() => client.execute({
    sql: `INSERT INTO pit_lane_entries(session_id, lap, game_id, car_id, track_id, pi, kind, stationary_seconds, loss_seconds, stop_ordinal, penalty_seconds, recorded_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(session_id, lap) DO UPDATE SET kind=excluded.kind, stationary_seconds=excluded.stationary_seconds,
      loss_seconds=excluded.loss_seconds, stop_ordinal=excluded.stop_ordinal, penalty_seconds=excluded.penalty_seconds, recorded_at=excluded.recorded_at`,
    args: [sessionId, entry.lap, info.gameId, info.carId, info.trackId, info.pi, entry.kind, entry.stationarySeconds, entry.lossSeconds, entry.stopOrdinal, entry.penaltySeconds ?? null, recordedAt],
  }));
}

function compoundsFromPackets(packets: readonly TelemetryPacket[]): FourWheels<string | null> {
  for (let index = packets.length - 1; index >= 0; index--) {
    const packet = packets[index]!;
    if (packet.f1?.tyreCompound) return [packet.f1.tyreCompound, packet.f1.tyreCompound, packet.f1.tyreCompound, packet.f1.tyreCompound];
    if (packet.acc?.tireCompound) return [packet.acc.tireCompound, packet.acc.tireCompound, packet.acc.tireCompound, packet.acc.tireCompound];
    if (packet.lmu && (packet.lmu.frontTireCompound || packet.lmu.rearTireCompound)) {
      const front = packet.lmu.frontTireCompound || null;
      const rear = packet.lmu.rearTireCompound || null;
      return [front, front, rear, rear];
    }
  }
  return [...EMPTY_COMPOUNDS];
}

function fuelAddedBetween(before: TelemetryPacket, after: TelemetryPacket, gameId: GameId): number | null {
  const a = Number.isFinite(before.Fuel) && before.Fuel >= 0 ? before.Fuel : null;
  const b = Number.isFinite(after.Fuel) && after.Fuel >= 0 ? after.Fuel : null;
  if (a == null || b == null || b <= a) return null;
  const threshold = gameId === "fm-2023" || gameId === "f1-2025" ? 0.005 : 0.5;
  return b - a >= threshold ? b - a : null;
}

function energyAddedBetween(before: TelemetryPacket, after: TelemetryPacket): number | null {
  const a = before.lmu?.virtualEnergy;
  const b = after.lmu?.virtualEnergy;
  if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b) || b <= a) return null;
  return b - a >= 0.005 ? b - a : null;
}

function stationaryPacket(packet: TelemetryPacket): boolean {
  return Number.isFinite(packet.Speed) && Math.abs(packet.Speed) <= 0.5;
}

function inferVisitFromPackets(packets: readonly TelemetryPacket[], lapNumber: number, gameId: GameId): PitServiceEvidence | null {
  if (packets.length === 0) return null;
  let pitStart = -1;
  let pitEnd = -1;
  let penalty: number | null = null;
  for (let index = 0; index < packets.length; index++) {
    const packet = packets[index]!;
    if (strategyPitState(packet) === true) {
      if (pitStart < 0) pitStart = index;
      pitEnd = index;
    }
    const value = packet.acc?.penaltyTime;
    if (value != null && Number.isFinite(value) && value > 0 && (penalty == null || value > penalty)) penalty = value;
  }
  if (pitStart < 0) {
    for (let windowStart = 0; windowStart < packets.length; windowStart++) {
      if (!stationaryPacket(packets[windowStart]!)) continue;
      let windowEnd = windowStart;
      while (windowEnd + 1 < packets.length && stationaryPacket(packets[windowEnd + 1]!)) windowEnd++;
      const before = packets[Math.max(0, windowStart - 1)]!;
      const after = packets[windowEnd]!;
      const fuel = fuelAddedBetween(before, after, gameId);
      const energy = energyAddedBetween(before, after);
      const compoundsAfter = compoundsFromPackets([after]);
      const changed = tyresChanged(before, after, compoundsFromPackets([before]), compoundsAfter);
      if (fuel != null || energy != null || changed.some((value) => value === true)) {
        const windowSeconds = (after.TimestampMS - packets[windowStart]!.TimestampMS) / 1000;
        return {
          entryLap: lapNumber,
          fuelAdded: fuel,
          tyresChanged: changed,
          compounds: compoundsAfter,
          energyAdded: energy,
          stationarySeconds: Number.isFinite(windowSeconds) ? Math.max(0, windowSeconds) : 0,
          penaltySeconds: penalty,
          pitSignal: false,
        };
      }
      windowStart = windowEnd;
    }
    return null;
  }
  const before = packets[Math.max(0, pitStart - 1)]!;
  const after = packets[Math.min(packets.length - 1, pitEnd + 1)]!;
  const compoundsBefore = compoundsFromPackets([before]);
  const compoundsAfter = compoundsFromPackets([after]);
  const changed = tyresChanged(before, after, compoundsBefore, compoundsAfter);
  const fuel = fuelAddedBetween(before, after, gameId);
  const energy = energyAddedBetween(before, after);
  let firstStationary: number | null = null;
  let lastStationary: number | null = null;
  for (let index = pitStart; index <= pitEnd; index++) {
    const packet = packets[index]!;
    if (stationaryPacket(packet) && Number.isFinite(packet.TimestampMS)) {
      if (firstStationary == null) firstStationary = packet.TimestampMS;
      lastStationary = packet.TimestampMS;
    }
  }
  const stationarySeconds = firstStationary != null && lastStationary != null ? Math.max(0, (lastStationary - firstStationary) / 1000) : 0;
  return {
    entryLap: lapNumber,
    fuelAdded: fuel,
    tyresChanged: changed,
    compounds: compoundsAfter,
    energyAdded: energy,
    stationarySeconds,
    penaltySeconds: penalty,
    pitSignal: true,
  };
}

export function skippedStopAt(remainingStopLaps: readonly number[], lap: number): boolean {
  return remainingStopLaps.length > 0 && remainingStopLaps[0]! < lap;
}

interface StopScheduleMatch {
  plannedLap: number | null;
  diff: number | null;
  nextIndex: number;
  reason: OffPlanReason | null;
  extra: boolean;
}

export function matchStopSchedule(plan: RacePlan, remainingStopLaps: readonly number[], currentPlanStintIndex: number, visitLap: number): StopScheduleMatch {
  const lastIndex = plan.stints.length - 1;
  const extra = remainingStopLaps.length === 0 || currentPlanStintIndex >= lastIndex;
  const plannedLap = extra ? null : remainingStopLaps[0]!;
  const diff = plannedLap == null ? null : visitLap - plannedLap;
  const reason: OffPlanReason | null = extra ? "extra-stop"
    : diff != null && diff < -1 ? "early-stop"
    : diff != null && diff > 1 ? "late-stop" : null;
  const nextIndex = extra ? lastIndex : Math.min(currentPlanStintIndex + 1, lastIndex);
  return { plannedLap, diff, nextIndex, reason, extra };
}

export function stopServiceFromVisit(visit: PitServiceEvidence): { kind: PitLaneEntry["kind"]; hasService: boolean } {
  const hasService = visit.fuelAdded != null || visit.energyAdded != null || visit.tyresChanged.some((value) => value === true);
  if (hasService) return { kind: "pit-stop", hasService: true };
  return { kind: visit.stationarySeconds > 0.5 ? "stop-go" : "drive-through", hasService: false };
}

function expectedTyreChange(plan: RacePlan, nextStintIndex: number): boolean {
  const stint = plan.stints[nextStintIndex];
  return stint?.changeTires !== false;
}

export function tyreVerdict(service: PitStopRecord["service"], fitted: FourWheels<string | null>, plan: RacePlan, nextStintIndex: number, gameId: GameId): FourWheels<TyreVerdict> {
  const expectedChange = expectedTyreChange(plan, nextStintIndex);
  const expectedCompounds = plan.stints[nextStintIndex]?.compounds ?? plan.stints[Math.max(0, nextStintIndex - 1)]?.compounds ?? EMPTY_COMPOUNDS;
  const reportsCompound = gameId !== "fm-2023" && gameId !== "ac-evo";
  return [0, 1, 2, 3].map((wheel) => {
    const actualChange = service.tyresChanged[wheel];
    const change: TyreVerdict["change"] = actualChange == null ? "not-checked" : actualChange === expectedChange ? "match" : "off-plan";
    const actualCompound = fitted[wheel]?.trim().toLowerCase() ?? null;
    const expectedCompound = expectedCompounds[wheel]?.trim().toLowerCase() ?? null;
    const compound: TyreVerdict["compound"] = !reportsCompound || actualCompound == null || expectedCompound == null
      ? "not-checked"
      : actualCompound === expectedCompound ? "match" : "off-plan";
    return { change, compound };
  }) as FourWheels<TyreVerdict>;
}

function rateFromPace(evidence: PaceEvidence, compound: string | null, wetness: WetnessBucket): { base: number; wearSlope: number; fuelSlope: number } | null {
  const cell = evidence.cells.find((candidate) => {
    if (candidate.wetness !== wetness) return false;
    const left = candidate.compound?.trim().toLowerCase() ?? null;
    const right = compound?.trim().toLowerCase() ?? null;
    return left === right;
  }) ?? evidence.cells.find((candidate) => candidate.wetness === wetness) ?? evidence.cells[0];
  if (!cell) return null;
  return { base: cell.baseLapSeconds, wearSlope: cell.wearSlope ?? 0, fuelSlope: cell.fuelSlope ?? 0 };
}

interface RemainingPlanRates {
  fuelPerLap: number | null;
  wearPerLap: number;
  energyPerLap: number | null;
  fuelReserve: number;
}

export function evaluatePlanRemaining(plan: RacePlan, execution: RacePlanExecution, state: SnapshotCurrent, completedLaps: number, evidence: PaceEvidence, rates: RemainingPlanRates): number | null {
  const remainingLaps = plan.totalLaps - completedLaps;
  if (remainingLaps <= 0) return 0;
  const stops = execution.remainingStopLaps.filter((lap) => lap > completedLaps && lap < plan.totalLaps);
  const endLaps = [...stops, plan.totalLaps];
  let lap = completedLaps;
  let wear = Math.max(...state.wear.filter((value): value is number => value != null), 0.05);
  let fuel = state.fuel ?? 0;
  let stintIndex = execution.currentPlanStintIndex;
  let total = 0;
  const fuelPerLap = rates.fuelPerLap ?? 0;
  const service = { refueling: supportsRaceRefueling(plan.gameId), pitTime: evidence.pitTime };
  for (const [index, end] of endLaps.entries()) {
    const stint = plan.stints[Math.min(stintIndex, plan.stints.length - 1)]!;
    const compound = state.fittedCompounds.find((value) => value != null) ?? stint.compounds.find((value) => value != null) ?? null;
    const model = rateFromPace(evidence, compound, state.wetness) ?? rateFromPace(evidence, null, state.wetness);
    if (!model) return null;
    const length = Math.max(0, end - lap);
    for (let step = 0; step < length; step++) {
      total += model.base + model.wearSlope * wear + model.fuelSlope * fuel;
      wear = Math.max(0, wear + rates.wearPerLap);
      fuel = Math.max(0, fuel - fuelPerLap);
    }
    lap = end;
    if (end < plan.totalLaps) {
      const next = plan.stints[Math.min(stintIndex + 1, plan.stints.length - 1)];
      const changesTyres = next?.changeTires !== false;
      const nextLength = endLaps[index + 1]! - end;
      const fuelAdded = nextLength * fuelPerLap;
      total += pitLossForService(service, fuelAdded, changesTyres, nextLength * (rates.energyPerLap ?? 0)).loss;
      if (service.refueling && fuelAdded > 0) fuel = rates.fuelReserve + fuelAdded;
      if (changesTyres) wear = rates.wearPerLap;
      stintIndex = Math.min(stintIndex + 1, plan.stints.length - 1);
    }
  }
  return total;
}

function replacementName(original: string): string {
  const suffix = " (live)";
  return `${original.slice(0, 120 - suffix.length)}${suffix}`;
}

function cleanPlanInput(plan: RacePlan, wetness: WetnessBucket, pitWindowIdealLap?: number | null): RacePlanInput {
  const weather = wetness === "dry" ? "dry" : wetness === "unknown" ? (plan.weather ?? "any") : "wet";
  const stints = plan.stints.map((stint) => {
    const { evidence: _evidence, baseline: _baseline, ...rest } = stint;
    return { ...rest, compounds: [...rest.compounds] as RacePlanStintInput["compounds"], expectedConditions: wetness === "unknown" ? undefined : wetness };
  });
  return {
    name: plan.name,
    gameId: plan.gameId,
    carId: plan.carId,
    trackId: plan.trackId,
    pi: plan.pi,
    totalLaps: plan.totalLaps,
    raceLength: plan.raceLength ?? { mode: "laps" },
    weather,
    fuelUnit: plan.fuelUnit,
    notes: plan.notes,
    generation: plan.generation ?? null,
    minPitStops: pitWindowIdealLap === undefined ? plan.minPitStops : (plan.minPitStops ?? defaultMinPitStops(plan.gameId, plan.totalLaps, pitWindowIdealLap)),
    maxPitStops: plan.maxPitStops,
    stints,
  };
}

function liveFuelCapacity(packets: readonly TelemetryPacket[]): number | null {
  for (let index = packets.length - 1; index >= 0; index--) {
    const capacity = packets[index]!.FuelCapacity;
    if (capacity != null && Number.isFinite(capacity) && capacity > 0) return capacity;
  }
  return null;
}

function withLiveCapacity(input: RacePlanInput, fuelCapacity: number | null): RacePlanInput {
  if (input.generation != null || input.fuelUnit !== "L" || fuelCapacity == null) return input;
  return { ...input, generation: { fuelCapacity, fuelReserve: 0, energyReserveFraction: 0 } };
}

function baselineFromPlan(plan: RacePlan) {
  for (const stint of plan.stints) {
    if (stint.baseline) return stint.baseline;
  }
  return null;
}

async function loadOptimizeContext(plan: RacePlan, sessionId: number, gameId: GameId, current: SnapshotCurrent): Promise<{
  input: OptimizeRacePlanInput;
  evidence: PaceEvidence & { baseline: Awaited<ReturnType<typeof getRacePlanGenerationEvidence>> };
  thresholds: (compound: string) => ReturnType<typeof getTireThresholds>;
  forecast: ReturnType<typeof getSessionForecast>;
}> {
  const evidence = await getFittedCompoundEvidence(
    await getPaceEvidence({ gameId, carId: plan.carId, trackId: plan.trackId, pi: plan.pi }, { sessionId }),
    sessionId,
    current.fittedCompounds,
    current.wetness,
  );
  const baseline = baselineFromPlan(plan) ?? await getRacePlanGenerationEvidence({ gameId, carId: plan.carId, trackId: plan.trackId, weather: plan.weather ?? "any" });
  const raceSeconds = plan.raceLength?.mode === "time" ? plan.raceLength.durationSeconds : null;
  const forecast = getSessionForecast(sessionId, raceSeconds);
  const thresholds = (compound: string) => getTireThresholds(getTireThresholdOverrides(), gameId, compound);
  return { input: { ...plan, baseline }, evidence: { ...evidence, baseline }, thresholds, forecast };
}

function optimizerState(current: SnapshotCurrent, lap: number, stopsMade: number, damage: DamageState | null): OptimizeRacePlanState {
  return {
    lap,
    completedLaps: lap,
    fuel: current.fuel,
    wear: current.wear,
    compounds: current.fittedCompounds,
    fittedCompounds: current.fittedCompounds,
    tyreAgeLaps: current.tyreAgeLaps,
    stopsMade,
    damage: damage && { ...damage, advice: null },
  };
}

interface LiveOptimization {
  inputs: string;
  result: OptimizeRacePlanResult;
}

/** `inputs` holds everything the optimiser reads, so an earlier result is reused only for the same question. */
function optimizeLivePlan(
  input: OptimizeRacePlanInput,
  context: Pick<Awaited<ReturnType<typeof loadOptimizeContext>>, "evidence" | "thresholds" | "forecast">,
  state: OptimizeRacePlanState,
  previous?: LiveOptimization,
): LiveOptimization {
  const inputs = JSON.stringify([input, context.evidence, getTireThresholdOverrides(), context.forecast, state]);
  if (previous?.inputs === inputs) return previous;
  return { inputs, result: optimizeRacePlanResult(input, context.evidence, context.thresholds, context.forecast, undefined, state) };
}

async function fallbackRates(sessionId: number, plan: RacePlan, state: SnapshotCurrent, lap: number): Promise<{ fuelPerLap: number | null; wearPerLap: number }> {
  const result = await client.execute({
    sql: "SELECT fuel_start, fuel_end, wear_start, wear_end FROM lap_conditions WHERE session_id = ? ORDER BY lap_id DESC LIMIT 20",
    args: [sessionId],
  });
  const fuelDeltas: number[] = [];
  const wearDeltas: number[] = [];
  for (const row of result.rows) {
    if (row.fuel_start != null && row.fuel_end != null) {
      const delta = Number(row.fuel_start) - Number(row.fuel_end);
      if (Number.isFinite(delta) && delta >= 0) fuelDeltas.push(delta);
    }
    if (row.wear_start != null && row.wear_end != null) {
      try {
        const before = JSON.parse(String(row.wear_start)) as FourWheels<number | null>;
        const after = JSON.parse(String(row.wear_end)) as FourWheels<number | null>;
        const deltas = [0, 1, 2, 3].map((wheel) => {
          const left = before[wheel];
          const right = after[wheel];
          return left != null && right != null && right >= left ? right - left : null;
        }).filter((value): value is number => value != null);
        if (deltas.length > 0) wearDeltas.push(Math.max(...deltas));
      } catch {}
    }
  }
  let fuelPerLap: number | null = fuelDeltas.length > 0 ? fuelDeltas.reduce((sum, value) => sum + value, 0) / fuelDeltas.length : null;
  const startFuel = plan.stints[0]?.startFuel;
  if (fuelPerLap == null && startFuel != null && state.fuel != null && lap > 0) {
    const delta = startFuel - state.fuel;
    if (delta > 0) fuelPerLap = delta / lap;
  }
  let wearPerLap: number | null = wearDeltas.length > 0 ? wearDeltas.reduce((sum, value) => sum + value, 0) / wearDeltas.length : null;
  if (wearPerLap == null) {
    const wearValues = state.wear.filter((value): value is number => value != null);
    wearPerLap = wearValues.length > 0 && lap > 0 ? Math.max(...wearValues) / lap : 0.01;
  }
  return { fuelPerLap, wearPerLap };
}

function liveWearRates(plan: RacePlan, evidence: PaceEvidence, wearPerLap: number): Record<string, number> {
  const compounds = new Set<string>();
  for (const stint of plan.stints) for (const compound of stint.compounds) if (compound != null) compounds.add(compound);
  for (const cell of evidence.cells) if (cell.compound != null) compounds.add(cell.compound);
  return Object.fromEntries([...compounds].map((compound) => [compound, wearPerLap]));
}

function makeStopRecord(input: {
  ordinal: number;
  lap: number;
  planStintIndex: number;
  visit: PitServiceEvidence;
  fitted: FourWheels<string | null>;
  verdict: FourWheels<TyreVerdict>;
  plannedLap: number | null;
}): PitStopRecord {
  return {
    ordinal: input.ordinal,
    lap: input.lap,
    planStintIndex: input.planStintIndex,
    service: {
      fuelAdded: input.visit.fuelAdded,
      tyresChanged: input.visit.tyresChanged,
      energyAdded: input.visit.energyAdded,
    },
    fittedCompounds: input.fitted,
    tyreVerdict: input.verdict,
    plannedLap: input.plannedLap,
    measured: null,
  };
}

function buildDrivenStints(originalPlan: RacePlan, stops: PitStopRecord[], plan: RacePlan): RacePlanStintInput[] {
  const stints: RacePlanStintInput[] = stops.map((stop, index) => {
    const compounds = index === 0
      ? (originalPlan.stints[0]?.compounds ?? stop.fittedCompounds)
      : (stops[index - 1]!.fittedCompounds.some((value) => value != null) ? stops[index - 1]!.fittedCompounds : plan.stints[0]?.compounds ?? stop.fittedCompounds);
    const previous = index > 0 ? stops[index - 1]! : null;
    const changed = previous ? previous.service.tyresChanged.some((value) => value === true) : true;
    return {
      endLap: stop.lap,
      startFuel: null,
      compounds: [...compounds] as RacePlanStintInput["compounds"],
      sourceSessionId: null,
      sourceStintId: null,
      ...(index > 0 && !changed ? { changeTires: false } : {}),
    };
  });
  return stints;
}

function combineStints(stops: PitStopRecord[], originalPlan: RacePlan, currentPlan: RacePlan, future: RacePlanStintInput[]): RacePlanStintInput[] {
  const driven = buildDrivenStints(originalPlan, stops, currentPlan);
  const copiedFuture = future.map((stint) => ({
    endLap: stint.endLap,
    startFuel: stint.startFuel,
    compounds: [...stint.compounds] as RacePlanStintInput["compounds"],
    sourceSessionId: null,
    sourceStintId: null,
    ...(stint.changeTires === false ? { changeTires: false } : {}),
    ...(stint.expectedConditions == null ? {} : { expectedConditions: stint.expectedConditions }),
  }));
  if (stops.length > 0 && copiedFuture.length > 0) {
    const last = stops.at(-1)!;
    if (!last.service.tyresChanged.some((value) => value === true)) {
      copiedFuture[0] = { ...copiedFuture[0]!, changeTires: false };
    }
  }
  return [...driven, ...copiedFuture];
}

function snapshotEnvelope(snapshot: RaceStrategySnapshot): Record<string, unknown> {
  return { type: "race-strategy-snapshot", snapshot };
}

function notifySnapshot(sessionId: number, snapshot: RaceStrategySnapshot): void {
  if (activeLiveSessionId === sessionId) wsManager.broadcastNotification(snapshotEnvelope(snapshot));
}

async function persistExecutionRow(sessionId: number, execution: RacePlanExecution, updatedAt: string, executor: DbExecutor = client): Promise<void> {
  await executor.execute({
    sql: `INSERT INTO race_plan_executions(session_id, plan_id, original_plan_id, plan_updated_at, execution_revision, state, updated_at)
      VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET plan_id=excluded.plan_id, original_plan_id=excluded.original_plan_id,
      plan_updated_at=excluded.plan_updated_at, execution_revision=excluded.execution_revision, state=excluded.state, updated_at=excluded.updated_at`,
    args: [sessionId, execution.planId, execution.originalPlanId, execution.planUpdatedAt, execution.executionRevision, JSON.stringify(execution), updatedAt],
  });
}

function livePitWindowIdealLap(packets: readonly TelemetryPacket[]): number | null {
  for (let index = packets.length - 1; index >= 0; index--) {
    const value = packets[index]!.f1?.pitStopWindowIdealLap;
    if (value != null && Number.isFinite(value)) return value;
  }
  return null;
}

function updateCurrentState(previous: SnapshotCurrent | undefined, lap: LiveLapInput, stopVisit: PitServiceEvidence | null): SnapshotCurrent {
  const age = (previous?.tyreAgeLaps ?? [0, 0, 0, 0]).map((value) => (value != null && Number.isFinite(value) ? value + 1 : 1)) as FourWheels<number | null>;
  if (stopVisit) {
    for (let wheel = 0; wheel < 4; wheel++) {
      if (stopVisit.tyresChanged[wheel] === true) age[wheel] = 0;
    }
  }
  return {
    fuel: lap.fuelEnd,
    wear: lap.wearEnd.some((value) => value != null) ? lap.wearEnd : (previous?.wear ?? EMPTY_WEAR),
    fittedCompounds: lap.compounds.some((value) => value != null) ? lap.compounds : (previous?.fittedCompounds ?? EMPTY_COMPOUNDS),
    tyreAgeLaps: age,
    wetness: lap.wetness,
    pitWindowIdealLap: livePitWindowIdealLap(lap.packets),
  };
}

async function loadLapRow(sessionId: number, lapNumber: number): Promise<{ lapTime: number; classification: LapClassification | null; isValid: boolean } | null> {
  const result = await client.execute({
    sql: "SELECT lap_time, classification, is_valid FROM laps WHERE session_id = ? AND lap_number = ? LIMIT 1",
    args: [sessionId, lapNumber],
  });
  const row = result.rows[0];
  if (!row) return null;
  return { lapTime: Number(row.lap_time), classification: row.classification as LapClassification | null, isValid: Number(row.is_valid) === 1 };
}

async function cleanStintLaps(sessionId: number, stopLap: number, previousStopLap: number | null): Promise<number[]> {
  const result = await client.execute({
    sql: "SELECT lap_number, lap_time, is_valid, classification FROM laps WHERE session_id = ? AND lap_number < ? AND lap_number > ? ORDER BY lap_number DESC",
    args: [sessionId, stopLap, previousStopLap ?? 0],
  });
  const values: number[] = [];
  for (const row of result.rows) {
    const classification = row.classification as LapClassification | null;
    if (Number(row.is_valid) !== 1) continue;
    if (classification === "in_lap" || classification === "out_lap" || classification === "pit_lap" || classification === "grid_start" || classification === "caution" || classification === "reset") continue;
    const lapTime = Number(row.lap_time);
    if (Number.isFinite(lapTime) && lapTime > 0) values.push(lapTime);
  }
  return values;
}

async function completeMeasurement(
  sessionId: number,
  info: SessionInfo,
  lap: LiveLapInput,
  stops: PitStopRecord[],
  entries: PitLaneEntry[],
  current: SnapshotCurrent,
): Promise<boolean> {
  let changed = false;
  for (const stop of stops) {
    if (stop.measured != null || stop.lap >= lap.lapNumber) continue;
    const inLap = await loadLapRow(sessionId, stop.lap);
    if (!inLap) continue;
    const evidence = await getPaceEvidence({ gameId: info.gameId, carId: info.carId, trackId: info.trackId, pi: info.pi }, { sessionId });
    const conditionRow = await client.execute({
      sql: `SELECT lc.compounds, lc.wetness, lc.wear_start, lc.wear_end, lc.fuel_start, lc.fuel_end
        FROM lap_conditions lc JOIN laps l ON l.id = lc.lap_id WHERE l.session_id = ? AND l.lap_number = ? LIMIT 1`,
      args: [sessionId, stop.lap],
    });
    const condition = conditionRow.rows[0];
    const wear = condition?.wear_start ? JSON.parse(String(condition.wear_start)) as FourWheels<number | null> : null;
    const compound = condition?.compounds ? (JSON.parse(String(condition.compounds)) as FourWheels<string | null>).find((value) => value != null) ?? null : null;
    const wetness = condition?.wetness ? String(condition.wetness) as WetnessBucket : current.wetness;
    const wearMax = wear ? Math.max(...wear.filter((value): value is number => value != null), 0) : null;
    const pace = paceModelLapSeconds(evidence, {
      compound,
      wetness,
      wear: wearMax,
      fuel: condition?.fuel_start == null ? null : Number(condition.fuel_start),
    });
    const previousStops = stops.filter((candidate) => candidate.lap < stop.lap).map((candidate) => candidate.lap);
    const previousStopLap = previousStops.length ? Math.max(...previousStops) : null;
    const clean = await cleanStintLaps(sessionId, stop.lap, previousStopLap);
    const entry = entries.find((candidate) => candidate.lap === stop.lap);
    const stationarySeconds = entry?.stationarySeconds ?? 0;
    const outStationary = stationaryInLap([...lap.packets], "out-lap", lap.lapTime, false);
    const stationaryIn = outStationary.seconds >= stationarySeconds && outStationary.label != null ? "out-lap" : "in-lap";
    const measured = measurePitStop({
      inLapSeconds: inLap.lapTime,
      outLapSeconds: lap.lapTime,
      cleanStintLapSeconds: clean,
      paceModelLapSeconds: pace,
      stationarySeconds: Math.max(stationarySeconds, outStationary.seconds),
      stationaryIn,
    });
    if (!measured) continue;
    await savePitStopMeasurement({
      sessionId,
      lap: stop.lap,
      gameId: info.gameId,
      carId: info.carId,
      trackId: info.trackId,
      pi: info.pi,
      measured,
      fuelAdded: stop.service.fuelAdded,
      tyresChanged: stop.service.tyresChanged,
      energyAdded: stop.service.energyAdded,
      recordedAt: lap.recordedAt,
    });
    stop.measured = measured;
    if (entry) entry.lossSeconds = measured.totalLossSeconds;
    await withDatabaseWrite(() => client.execute({
      sql: "UPDATE pit_lane_entries SET loss_seconds = ? WHERE session_id = ? AND lap = ?",
      args: [measured.totalLossSeconds, sessionId, stop.lap],
    }));
    invalidatePaceEvidence({ gameId: info.gameId, carId: info.carId, trackId: info.trackId, pi: info.pi });
    changed = true;
  }
  return changed;
}

export function stopLimitExceeded(plan: RacePlan, execution: RacePlanExecution, futureStops: number): boolean {
  const max = plan.maxPitStops;
  if (max == null) return false;
  return execution.stops.length > max || execution.stops.length + futureStops > max;
}

export function planInfeasibleForWetness(plan: RacePlan, execution: RacePlanExecution, gameId: GameId, wetness: WetnessBucket): boolean {
  if (wetness === "unknown") return false;
  const remaining = plan.stints.slice(Math.min(execution.currentPlanStintIndex, plan.stints.length - 1));
  if (remaining.length === 0) return false;
  return remaining.some((stint) => stint.compounds.some((compound) => compound != null && !compoundFeasibleForWetness(gameId, compound, wetness)));
}

async function applyReplacement(
  sessionInfo: SessionInfo,
  originalPlanSource: RacePlan,
  execution: RacePlanExecution,
  currentState: SnapshotCurrent,
  evidence: PaceEvidence,
  completedLaps: number,
  reason: OffPlanReason,
  reasonLap: number,
  now: string,
  damage: DamageState | null,
  fuelCapacity: number | null,
): Promise<{ execution: RacePlanExecution; plan: RacePlan | null; feasible: boolean }> {
  const originalPlan = execution.originalPlanId === originalPlanSource.id ? originalPlanSource : await getRacePlan(execution.originalPlanId).catch(() => originalPlanSource);
  const activePlan = execution.planId === originalPlan.id ? originalPlan : await getRacePlan(execution.planId).catch(() => originalPlan);
  const context = await loadOptimizeContext(activePlan, sessionInfo.id, sessionInfo.gameId, currentState);
  const input = withLiveCapacity(cleanPlanInput(activePlan, currentState.wetness, currentState.pitWindowIdealLap ?? null), fuelCapacity);
  const rates = await fallbackRates(sessionInfo.id, activePlan, currentState, completedLaps);
  const optimizeInput: OptimizeRacePlanInput = {
    ...input,
    baseline: context.evidence.baseline,
    rates: { fuelPerLap: supportsRaceRefueling(sessionInfo.gameId) ? rates.fuelPerLap : null, wearPerLap: liveWearRates(activePlan, evidence, rates.wearPerLap) },
  };
  const result = optimizeRacePlanResult(optimizeInput, context.evidence, context.thresholds, context.forecast, undefined, optimizerState(currentState, completedLaps, execution.stops.length, damage));
  if (!result.ok || result.plans.length === 0) {
    return { execution: { ...execution, activeFeasible: false }, plan: null, feasible: false };
  }
  const recommended = result.plans[0]!;
  const stops = execution.stops;
  const combined = combineStints(stops, originalPlan, activePlan, recommended.stints);
  const validCombined = combined.filter((stint, index, list) => {
    if (stint.endLap <= (index === 0 ? 0 : list[index - 1]!.endLap)) return false;
    return stint.endLap <= activePlan.totalLaps;
  });
  if (validCombined.length === 0 || validCombined.at(-1)!.endLap !== activePlan.totalLaps) return { execution: { ...execution, activeFeasible: false }, plan: null, feasible: false };
  const replacementId = execution.replacement?.planId ?? randomUUID();
  const existing = execution.replacement ? await getRacePlan(replacementId).catch(() => null) : null;
  const createdAt = existing?.createdAt ?? now;
  const parsedInput = RacePlanInputSchema.parse({
    ...cleanPlanInput({ ...originalPlan, totalLaps: activePlan.totalLaps, raceLength: activePlan.raceLength }, originalPlan.weather === "wet" ? "wet" : originalPlan.weather === "dry" ? "dry" : activePlan.weather === "wet" ? "wet" : activePlan.weather === "dry" ? "dry" : "unknown"),
    name: replacementName(originalPlan.name),
    weather: originalPlan.weather ?? "any",
    stints: validCombined,
    maxPitStops: activePlan.maxPitStops,
    minPitStops: activePlan.minPitStops,
  });
  const stintsWithEvidence = parsedInput.stints.map((stint) => ({ ...stint, evidence: null, baseline: null }));
  const plan = RacePlanSchema.parse({
    ...parsedInput,
    id: replacementId,
    createdAt,
    updatedAt: now,
    stints: stintsWithEvidence,
    projection: recommended.projection,
    derivedFrom: { planId: originalPlan.id, sessionId: sessionInfo.id, lap: reasonLap, reason },
    ...(originalPlan.origin === "auto" ? { origin: "auto" as const } : {}),
  });
  const futureStops = recommended.stints.slice(0, -1).map((stint) => stint.endLap);
  const prefixCount = stops.length;
  const currentIndex = Math.min(combined.length - 1, prefixCount);
  const nextExecution: RacePlanExecution = {
    ...execution,
    planId: replacementId,
    originalPlanId: originalPlan.id,
    replacement: { planId: replacementId, lap: reasonLap, reason },
    planUpdatedAt: now,
    executionRevision: execution.executionRevision + 1,
    currentPlanStintIndex: currentIndex,
    stops,
    active: "planned",
    activeFeasible: true,
    stopLimitExceeded: stopLimitExceeded(activePlan, execution, futureStops.length),
    remainingStopLaps: futureStops,
    recalculated: null,
    boxSuggestion: null,
  };
  return { execution: nextExecution, plan, feasible: true };
}

async function saveReplacementInTransaction(sessionInfo: SessionInfo, plan: RacePlan, execution: RacePlanExecution, state: StrategyStateJson, lap: number, revision: number, now: string, executor: DbExecutor): Promise<void> {
  await executor.execute({
    sql: `INSERT INTO race_plans(id, game_id, car_id, track_id, pi, created_at, updated_at, payload, derived_from)
      VALUES(?,?,?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET game_id=excluded.game_id, car_id=excluded.car_id, track_id=excluded.track_id, pi=excluded.pi,
      updated_at=excluded.updated_at, payload=excluded.payload, derived_from=excluded.derived_from`,
    args: [plan.id, plan.gameId, plan.carId, plan.trackId, plan.pi, plan.createdAt, plan.updatedAt, JSON.stringify(plan), plan.derivedFrom ? JSON.stringify(plan.derivedFrom) : null],
  });
  await executor.execute({
    sql: `INSERT INTO session_race_plans(session_id, plan_id, driver_key, captured_at, payload) VALUES(?,?,?,?,?)
      ON CONFLICT(session_id) DO UPDATE SET plan_id=excluded.plan_id, captured_at=excluded.captured_at, payload=excluded.payload`,
    args: [sessionInfo.id, plan.id, "local-player", now, JSON.stringify(plan)],
  });
  if (plan.origin !== "auto") {
    await executor.execute({
      sql: `INSERT INTO active_race_plans(game_id, car_id, track_id, plan_id) VALUES(?,?,?,?)
        ON CONFLICT(game_id, car_id, track_id) DO UPDATE SET plan_id=excluded.plan_id`,
      args: [plan.gameId, plan.carId, plan.trackId, plan.id],
    });
  }
  await persistExecutionRow(sessionInfo.id, execution, now, executor);
  await saveStateRow(sessionInfo.id, revision, lap, state, now, executor);
}

export function evaluateRecalculationOffer(gain: number, marginSeconds: number, hasExisting: boolean): boolean {
  return hasExisting ? gain > 0 : gain > marginSeconds;
}

export function boxSuggestionFor(recalcStop: number | null, activeNext: number | null, gain: number): { lap: number; gainSeconds: number } | null {
  return recalcStop != null && (activeNext == null || recalcStop < activeNext)
    ? { lap: recalcStop, gainSeconds: Math.max(0, gain) }
    : null;
}

async function applyRecalculationOffer(
  sessionInfo: SessionInfo,
  plan: RacePlan,
  execution: RacePlanExecution,
  currentState: SnapshotCurrent,
  evidence: PaceEvidence,
  completedLaps: number,
  damage: DamageState | null,
): Promise<{ execution: RacePlanExecution; changed: boolean; offer: { gainSeconds: number; nextStopLap: number | null; stops: number } | null; optimization: LiveOptimization }> {
  const context = await loadOptimizeContext(plan, sessionInfo.id, sessionInfo.gameId, currentState);
  const input = cleanPlanInput(plan, currentState.wetness, currentState.pitWindowIdealLap ?? null);
  const rates = await fallbackRates(sessionInfo.id, plan, currentState, completedLaps);
  const liveInput = { ...input, baseline: context.evidence.baseline, rates: { fuelPerLap: supportsRaceRefueling(sessionInfo.gameId) ? rates.fuelPerLap : null, wearPerLap: liveWearRates(plan, evidence, rates.wearPerLap) } };
  const optimization = optimizeLivePlan(
    liveInput,
    context,
    optimizerState(currentState, completedLaps, execution.stops.length, damage),
  );
  const { result } = optimization;
  if (!result.ok || result.plans.length === 0) return { execution, changed: false, offer: null, optimization };
  const recommended = result.plans[0]!;
  if (recommended.projection.raceSeconds == null) return { execution, changed: false, offer: null, optimization };
  const serviceRates = planServiceRates(liveInput, context.evidence);
  const activeRemaining = evaluatePlanRemaining(plan, execution, currentState, completedLaps, evidence, {
    ...serviceRates,
    fuelPerLap: rates.fuelPerLap ?? serviceRates.fuelPerLap,
    wearPerLap: rates.wearPerLap,
  });
  if (activeRemaining == null) return { execution, changed: false, offer: null, optimization };
  const gain = activeRemaining - recommended.projection.raceSeconds;
  const hasExisting = execution.recalculated != null && execution.active === "recalculated";
  const margin = recommended.projection.marginSeconds;
  const offer = evaluateRecalculationOffer(gain, margin, hasExisting);
  const recalcStop = recommended.stints.length > 1 ? recommended.stints[0]!.endLap : null;
  const activeNext = upcomingStopLaps(execution)[0] ?? null;
  const box = boxSuggestionFor(recalcStop, activeNext, gain);
  if (offer) {
    const next: RacePlanExecution = {
      ...execution,
      active: "recalculated",
      recalculated: recommended,
      boxSuggestion: box,
      stopLimitExceeded: stopLimitExceeded(plan, execution, execution.remainingStopLaps.length),
    };
    const changed = JSON.stringify(next) !== JSON.stringify(execution);
    return { execution: next, changed, offer: { gainSeconds: gain, nextStopLap: recalcStop, stops: recommended.stints.length - 1 }, optimization };
  }
  if (hasExisting) {
    const next: RacePlanExecution = {
      ...execution,
      active: "planned",
      recalculated: null,
      boxSuggestion: null,
    };
    return { execution: next, changed: true, offer: null, optimization };
  }
  return { execution, changed: false, offer: null, optimization };
}

interface LiveTimedFinish { finishLap: number; averageLapSeconds: number }

async function recentCleanLapSeconds(sessionId: number): Promise<number | null> {
  const result = await client.execute({
    sql: "SELECT c.lap_seconds, c.valid, c.classification, l.invalid_reason FROM lap_conditions c JOIN laps l ON l.id = c.lap_id WHERE c.session_id = ? ORDER BY c.lap_id DESC LIMIT 20",
    args: [sessionId],
  });
  const laps = result.rows
    .filter((row) => isDrivenPaceLap({ isValid: Number(row.valid) === 1, invalidReason: row.invalid_reason as string | null, classification: row.classification as LapClassification | null }) && Number(row.lap_seconds) > 10)
    .map((row) => Number(row.lap_seconds))
    .reverse();
  return cleanLapAverageFromLaps(laps);
}

async function liveTimedFinish(plan: RacePlan, input: LiveLapInput): Promise<LiveTimedFinish | null> {
  if (plan.raceLength?.mode !== "time") return null;
  const last = input.packets.at(-1);
  if (!last) return null;
  const timeLeft = raceTimeLeftSeconds(last);
  if (timeLeft == null) return null;
  const averageLapSeconds = await recentCleanLapSeconds(input.sessionId);
  if (averageLapSeconds == null) return null;
  const timeLaps = Math.max(1, Math.ceil(timeLeft / averageLapSeconds));
  const totalLaps = raceTotalLaps(last);
  if (totalLaps != null && totalLaps - input.lapNumber <= timeLaps) return null;
  return { finishLap: input.lapNumber + timeLaps, averageLapSeconds };
}

function livePlanFor(plan: RacePlan, live: LiveTimedFinish): RacePlan {
  if (plan.raceLength?.mode !== "time") return plan;
  return {
    ...plan,
    totalLaps: live.finishLap,
    raceLength: { mode: "time", averageLapSeconds: live.averageLapSeconds, durationSeconds: live.finishLap * live.averageLapSeconds },
  };
}

type AutoPlanLapResult = Awaited<ReturnType<typeof advanceAutoRacePlan>>;

interface RecalculationOffer {
  gainSeconds: number;
  nextStopLap: number | null;
  stops: number;
}

/** One completed lap while it is processed. Steps update it; nothing but pit evidence is stored before `persistLiveLap`. */
interface LiveLapRun {
  input: LiveLapInput;
  session: SessionInfo;
  stateJson: StrategyStateJson;
  auto: AutoPlanLapResult;
  /** The session plan as saved. */
  plan: RacePlan | null;
  /** The session plan, with the live finish lap when a race clock moves it. */
  activePlan: RacePlan | null;
  execution: RacePlanExecution | null;
  executionChanged: boolean;
  planSwitched: boolean;
  noPlanStops: PitStopRecord[];
  visits: PitServiceEvidence[];
  processedVisits: Set<number>;
  stopVisit: PitServiceEvidence | null;
  offPlanReason: OffPlanReason | null;
  offPlanLap: number;
  replacementPlan: RacePlan | null;
  hadReplacement: boolean;
  offer: RecalculationOffer | null;
  optimization: LiveOptimization | undefined;
}

async function advanceLiveAutoPlan(input: LiveLapInput, session: SessionInfo, sessionPlan: RacePlan | null, stored: StoredAutoPlan | null): Promise<AutoPlanLapResult> {
  if (!supportsAutoRacePlan(session.gameId)) return { stored, plan: null, created: false };
  const pitVisitSeen = input.visits.length > 0 || (await loadPitLaneEntries(input.sessionId)).length > 0;
  return advanceAutoRacePlan({
    session,
    lap: input.lapNumber,
    packet: input.packets.at(-1),
    wetness: input.wetness,
    sessionPlan,
    stored,
    pitVisitSeen,
  });
}

function planMatchesSession(plan: RacePlan, session: SessionInfo): boolean {
  if (plan.gameId !== session.gameId || plan.carId !== session.carId || plan.trackId !== session.trackId) return false;
  return session.gameId !== "fm-2023" || session.pi == null || plan.pi === session.pi;
}

async function resolveSessionPlan(input: LiveLapInput, session: SessionInfo, storedAuto: StoredAutoPlan | null | undefined): Promise<{ auto: AutoPlanLapResult; plan: RacePlan | null }> {
  if (!featureFlags().racePlanner) return { auto: { stored: null, plan: null, created: false }, plan: null };
  let strategy = await getSessionRaceStrategy(input.sessionId);
  const auto = await advanceLiveAutoPlan(input, session, strategy?.plan ?? null, storedAuto ?? null);
  if (auto.plan) strategy = { plan: auto.plan, driverKey: AUTO_PLAN_DRIVER_KEY };
  return { auto, plan: strategy && planMatchesSession(strategy.plan, session) ? strategy.plan : null };
}

function startExecution(sessionId: number, plan: RacePlan, carriedStops: PitStopRecord[]): RacePlanExecution {
  const execution: RacePlanExecution = {
    sessionId,
    planId: plan.id,
    originalPlanId: plan.id,
    replacement: null,
    planUpdatedAt: plan.updatedAt,
    executionRevision: 1,
    currentPlanStintIndex: 0,
    stops: carriedStops,
    active: "planned",
    activeFeasible: true,
    stopLimitExceeded: false,
    pitLaneEntries: [],
    damage: null,
    remainingStopLaps: plan.stints.slice(0, -1).map((stint) => stint.endLap),
    liveFinishLap: null,
    recalculated: null,
    boxSuggestion: null,
  };
  execution.stopLimitExceeded = stopLimitExceeded(plan, execution, 0);
  return execution;
}

/** The driver switched plans, or the automatic plan was rewritten in place. */
function planChangedUnderExecution(plan: RacePlan, execution: RacePlanExecution, auto: AutoPlanLapResult): boolean {
  if (execution.planId === plan.id) return auto.plan != null && !auto.created;
  return execution.replacement?.planId !== plan.id;
}

async function executionForPlan(sessionId: number, plan: RacePlan, stored: RacePlanExecution | null, auto: AutoPlanLapResult, stopsSoFar: PitStopRecord[] | undefined): Promise<RacePlanExecution> {
  if (!stored) return startExecution(sessionId, plan, stopsSoFar ? [...stopsSoFar] : []);
  return planChangedUnderExecution(plan, stored, auto) ? reanchorPlanOnSwitch(plan, stored) : stored;
}

async function loadLiveExecution(sessionId: number, plan: RacePlan | null, auto: AutoPlanLapResult, stopsSoFar: PitStopRecord[] | undefined): Promise<RacePlanExecution | null> {
  const stored = (await loadExecution(sessionId))?.state ?? null;
  const execution = plan ? await executionForPlan(sessionId, plan, stored, auto, stopsSoFar) : stored;
  if (execution) execution.pitLaneEntries = await loadPitLaneEntries(sessionId);
  return execution;
}

function pitVisitsOf(input: LiveLapInput, gameId: GameId): PitServiceEvidence[] {
  if (input.visits.length > 0) return input.visits.map((visit) => ({ ...visit }));
  const inferred = inferVisitFromPackets(input.packets, input.lapNumber, gameId);
  return inferred ? [inferred] : [];
}

function runsDifferentPlan(execution: RacePlanExecution | null, before: StrategyChangeView | undefined): boolean {
  return execution != null && before?.planId != null && execution.planId !== before.planId;
}

/** Loads everything the lap builds on, or null when the session is unknown. */
async function startLiveLap(input: LiveLapInput): Promise<LiveLapRun | null> {
  const session = await loadSession(input.sessionId);
  if (!session) return null;
  const { state: stateJson } = await loadStateRow(input.sessionId);
  const { auto, plan } = await resolveSessionPlan(input, session, stateJson.auto);
  const execution = await loadLiveExecution(input.sessionId, plan, auto, stateJson.pitStops);
  const planSwitched = runsDifferentPlan(execution, stateJson.changeView);
  const visits = pitVisitsOf(input, session.gameId);
  const processedVisits = new Set(stateJson.processedVisits ?? []);
  const liveRace = plan ? await liveTimedFinish(plan, input) : null;
  const run: LiveLapRun = {
    input,
    session,
    stateJson,
    auto,
    plan,
    activePlan: plan && liveRace ? livePlanFor(plan, liveRace) : plan,
    execution,
    executionChanged: false,
    planSwitched,
    noPlanStops: stateJson.pitStops ?? [],
    visits,
    processedVisits,
    stopVisit: null,
    offPlanReason: null,
    offPlanLap: input.lapNumber,
    replacementPlan: null,
    hadReplacement: false,
    offer: null,
    optimization: undefined,
  };
  setLiveFinishLap(run, liveRace?.finishLap ?? null);
  return run;
}

function setLiveFinishLap(run: LiveLapRun, liveFinishLap: number | null): void {
  if (!run.execution || run.execution.liveFinishLap === liveFinishLap) return;
  run.execution.liveFinishLap = liveFinishLap;
  run.executionChanged = true;
}

function recordStopOnPlan(run: LiveLapRun, execution: RacePlanExecution, plan: RacePlan, visit: PitServiceEvidence, visitLap: number, fitted: FourWheels<string | null>): void {
  const remaining = execution.remainingStopLaps;
  const { plannedLap, diff, nextIndex, reason: scheduleReason } = matchStopSchedule(plan, remaining, execution.currentPlanStintIndex, visitLap);
  const verdict = tyreVerdict({ fuelAdded: visit.fuelAdded, tyresChanged: visit.tyresChanged, energyAdded: visit.energyAdded }, fitted, plan, nextIndex, run.session.gameId);
  const tyreOffPlan = verdict.some((wheel) => wheel.change === "off-plan" || wheel.compound === "off-plan");
  const reason = scheduleReason ?? (tyreOffPlan ? "tyres" : null);
  execution.stops.push(makeStopRecord({ ordinal: execution.stops.length + 1, lap: visitLap, planStintIndex: nextIndex, visit, fitted, verdict, plannedLap }));
  run.executionChanged = true;
  if (reason) {
    run.offPlanReason = reason;
    run.offPlanLap = visitLap;
    return;
  }
  const delta = diff ?? 0;
  execution.currentPlanStintIndex = nextIndex;
  execution.remainingStopLaps = remaining.slice(1).map((lap) => lap + delta);
  execution.active = delta !== 0 ? "re-anchored" : "planned";
  execution.recalculated = null;
  execution.boxSuggestion = null;
}

function recordStopWithoutPlan(stops: PitStopRecord[], visit: PitServiceEvidence, visitLap: number, fitted: FourWheels<string | null>): void {
  const verdict: FourWheels<TyreVerdict> = [0, 1, 2, 3].map(() => ({ change: "not-checked", compound: "not-checked" })) as FourWheels<TyreVerdict>;
  stops.push(makeStopRecord({ ordinal: stops.length + 1, lap: visitLap, planStintIndex: 0, visit, fitted, verdict, plannedLap: null }));
}

/** The service's compounds, else those fitted before the lap, else those on the car now. */
function compoundsAfterVisit(run: LiveLapRun, visit: PitServiceEvidence): FourWheels<string | null> {
  if (visit.compounds.some((value) => value != null)) return visit.compounds;
  return run.stateJson.current?.fittedCompounds ?? run.input.compounds;
}

function pitLaneEntryFor(run: LiveLapRun, visit: PitServiceEvidence, lap: number, kind: PitLaneEntry["kind"]): PitLaneEntry {
  const stops = run.execution?.stops ?? run.noPlanStops;
  return {
    lap,
    kind,
    stationarySeconds: visit.stationarySeconds,
    lossSeconds: null,
    stopOrdinal: kind === "pit-stop" ? stops.length + 1 : null,
    ...(visit.penaltySeconds == null ? {} : { penaltySeconds: visit.penaltySeconds }),
  };
}

async function recordVisit(run: LiveLapRun, visit: PitServiceEvidence): Promise<void> {
  const { input, session, execution, activePlan } = run;
  const visitLap = visit.entryLap > 0 ? Math.min(visit.entryLap, input.lapNumber) : input.lapNumber;
  const { kind, hasService } = stopServiceFromVisit(visit);
  if (kind === "pit-stop") run.stopVisit = visit;
  const entry = pitLaneEntryFor(run, visit, visitLap, kind);
  if (execution && !execution.pitLaneEntries.some((known) => known.lap === visitLap)) execution.pitLaneEntries.push(entry);
  await savePitLaneEntry(input.sessionId, session, entry, input.recordedAt);
  if (!hasService) return;
  const fitted = compoundsAfterVisit(run, visit);
  if (execution && activePlan) recordStopOnPlan(run, execution, activePlan, visit, visitLap, fitted);
  else recordStopWithoutPlan(run.noPlanStops, visit, visitLap, fitted);
}

async function recordNewVisits(run: LiveLapRun): Promise<void> {
  for (const visit of run.visits) {
    if (run.processedVisits.has(visit.entryLap)) continue;
    run.processedVisits.add(visit.entryLap);
    await recordVisit(run, visit);
  }
}

function trackLapDamage(run: LiveLapRun, evidence: PaceEvidence): { track: DamageTrack | null; state: DamageState | null } {
  const { input, stateJson, activePlan } = run;
  const lapDamageInfo = lapDamage(input.packets, run.session.gameId);
  const startWear = (stateJson.current?.wear ?? input.wearEnd).filter((value): value is number => value != null);
  const expectedLapSeconds = paceModelLapSeconds(evidence, {
    compound: input.compounds.find((value) => value != null) ?? null,
    wetness: input.wetness,
    wear: startWear.length > 0 ? startWear.reduce((sum, value) => sum + value, 0) / startWear.length : null,
    fuel: input.fuelStart,
  });
  const track = advanceDamageTrack(stateJson.damage ?? null, {
    lapNumber: input.lapNumber,
    channels: lapDamageInfo.end,
    lapSeconds: input.lapTime,
    expectedLapSeconds,
    valid: input.valid,
    classification: input.classification,
  });
  const state = toDamageState(track, {
    remainingLaps: activePlan ? activePlan.totalLaps - input.lapNumber : null,
    repairSeconds: loadSettings().pitRepairSeconds,
    advice: null,
  });
  return { track, state };
}

function suggestsBoxToRepair(execution: RacePlanExecution | null): boolean {
  if (execution?.active !== "recalculated" || execution.boxSuggestion == null) return false;
  return execution.recalculated?.repairAtStop[0] === true;
}

function withRepairAdvice(damage: DamageState | null, plan: RacePlan | null, execution: RacePlanExecution | null): DamageState | null {
  if (!damage) return null;
  const advice = repairAdvice({
    damage,
    totalLaps: plan?.totalLaps ?? null,
    nextStopLap: upcomingStopLaps(execution)?.[0] ?? null,
    boxToRepair: suggestsBoxToRepair(execution),
  });
  return { ...damage, advice };
}

/** A stop already judged off-plan this lap keeps its own reason and lap. */
function checkPlanStillFits(run: LiveLapRun, plan: RacePlan, execution: RacePlanExecution, wetness: WetnessBucket): void {
  if (run.offPlanReason) return;
  if (planInfeasibleForWetness(plan, execution, run.session.gameId, wetness)) run.offPlanReason = "infeasible";
  else if (skippedStopAt(execution.remainingStopLaps, run.input.lapNumber)) run.offPlanReason = "skipped-stop";
}

async function replaceOffPlan(run: LiveLapRun, plan: RacePlan, execution: RacePlanExecution, reason: OffPlanReason, current: SnapshotCurrent, evidence: PaceEvidence, damage: DamageState | null): Promise<void> {
  const { input, session } = run;
  run.hadReplacement = execution.replacement != null;
  const result = await applyReplacement(session, plan, execution, current, evidence, input.lapNumber, reason, run.offPlanLap, input.recordedAt, damage, liveFuelCapacity(input.packets));
  run.replacementPlan = result.plan;
  if (!result.plan && execution.activeFeasible === false) return;
  run.execution = result.execution;
  run.executionChanged = true;
}

async function offerRecalculation(run: LiveLapRun, plan: RacePlan, execution: RacePlanExecution, current: SnapshotCurrent, evidence: PaceEvidence, damage: DamageState | null): Promise<void> {
  const result = await applyRecalculationOffer(run.session, plan, execution, current, evidence, run.input.lapNumber, damage);
  run.optimization = result.optimization;
  run.offer = result.offer;
  if (!result.changed) return;
  run.execution = result.execution;
  run.executionChanged = true;
}

/** Off plan, the plan is replaced at once. On plan, only the newest lap searches for a better one. */
async function adjustPlan(run: LiveLapRun, latest: boolean, current: SnapshotCurrent, evidence: PaceEvidence, damage: DamageState | null): Promise<void> {
  const { execution, activePlan } = run;
  if (!execution || !activePlan) return;
  checkPlanStillFits(run, activePlan, execution, current.wetness);
  if (run.offPlanReason) {
    await replaceOffPlan(run, activePlan, execution, run.offPlanReason, current, evidence, damage);
    return;
  }
  if (latest) await offerRecalculation(run, activePlan, execution, current, evidence, damage);
  const adjusted = run.execution ?? execution;
  const futureStops = adjusted.remainingStopLaps.filter((lap) => lap < activePlan.totalLaps).length;
  adjusted.stopLimitExceeded = stopLimitExceeded(activePlan, adjusted, futureStops);
}

function describePlanChange(run: LiveLapRun): PlanChange | null {
  const { execution, planSwitched, replacementPlan } = run;
  if (!execution || (!replacementPlan && !planSwitched)) return null;
  const stopLaps = upcomingStopLaps(execution);
  const stops = { nextStopLap: stopLaps[0] ?? null, remainingStops: stopLaps.length };
  if (!replacementPlan) return { kind: "switched", reason: null, ...stops, projectedFinishSeconds: null };
  return {
    kind: run.hadReplacement ? "updated" : "created",
    reason: run.offPlanReason,
    ...stops,
    projectedFinishSeconds: replacementPlan.projection?.raceSeconds ?? null,
  };
}

type StrategyEventDraft = ReturnType<typeof detectStrategyEvents>[number];

function stopLapsAhead(run: LiveLapRun, plan: RacePlan): number[] {
  if (run.execution?.planId === plan.id) return upcomingStopLaps(run.execution);
  return plan.stints.slice(0, -1).map((stint) => stint.endLap).filter((lap) => lap > run.input.lapNumber);
}

function autoPlanEvent(run: LiveLapRun): StrategyEventDraft | null {
  const { input, auto } = run;
  if (auto.plan && auto.created) {
    const stopLaps = stopLapsAhead(run, auto.plan);
    return { lap: input.lapNumber, at: input.recordedAt, eventKey: "auto-plan-ready", severity: "info", payload: { planId: auto.plan.id, nextStopLap: stopLaps[0] ?? null, remainingStops: stopLaps.length }, dedupeKey: `auto-plan-ready:${auto.plan.id}` };
  }
  const autoState = auto.stored?.status.state;
  if (run.plan || (autoState !== "waiting" && autoState !== "failed")) return null;
  return { lap: input.lapNumber, at: input.recordedAt, eventKey: "strategy-pending", severity: "info", payload: {}, dedupeKey: "strategy-pending" };
}

/** Stores the lap in one transaction. Null when a driver chose a plan meanwhile and the automatic plan must give way. */
function persistLiveLap(run: LiveLapRun, state: StrategyStateJson, drafts: StrategyEventDraft[], stops: PitStopRecord[], entries: PitLaneEntry[]): Promise<PipelineEvent<StrategyEventPayload>[] | null> {
  const { input, session, auto, execution, replacementPlan } = run;
  const { sessionId, lapNumber, recordedAt } = input;
  return withDatabaseWrite(() => withDatabaseTransaction(async (tx) => {
    const latestRow = await loadStateRow(sessionId, tx);
    const revision = Math.max(latestRow.revision, 1) + 1;
    if (auto.plan && !(await saveAutoPlanInTransaction(tx, sessionId, auto.plan, auto.created, recordedAt))) return null;
    if (replacementPlan && execution) {
      await saveReplacementInTransaction(session, replacementPlan, execution, state, lapNumber, revision, recordedAt, tx);
    } else {
      if (execution) await persistExecutionRow(sessionId, execution, recordedAt, tx);
      await saveStateRow(sessionId, revision, lapNumber, state, recordedAt, tx);
    }
    const events = await recordStrategyEvents(sessionId, drafts, tx);
    await updateMeasuredStopEvents(sessionId, stops, entries, tx);
    return events;
  }));
}

async function updateMeasuredStopEvents(sessionId: number, stops: PitStopRecord[], entries: PitLaneEntry[], tx: Transaction): Promise<void> {
  for (const stop of stops) {
    const entry = entries.find((candidate) => candidate.lap === stop.lap);
    if (stop.measured && entry) await updateStrategyEventPayload(sessionId, pitStopDedupeKey(stop.lap), pitStopPayload(entry, stop), tx);
  }
}

function finishExecution(run: LiveLapRun, execution: RacePlanExecution, entries: PitLaneEntry[], damage: DamageState | null): void {
  execution.pitLaneEntries = entries;
  // applyReplacement already advanced the revision of a replaced plan.
  if (run.executionChanged && !run.replacementPlan) execution.executionRevision += 1;
  execution.damage = damage;
}

function detectLapEvents(run: LiveLapRun, after: StrategyChangeView, damage: DamageState | null, stops: PitStopRecord[], entries: PitLaneEntry[]): StrategyEventDraft[] {
  const drafts = detectStrategyEvents({
    lap: run.input.lapNumber,
    at: run.input.recordedAt,
    before: run.stateJson.changeView ?? null,
    after,
    entries,
    stops,
    planChange: describePlanChange(run),
    offPlanReason: run.offPlanReason,
    damage,
    offer: run.offer,
    box: run.execution?.boxSuggestion ?? null,
  });
  const autoEvent = autoPlanEvent(run);
  if (autoEvent) drafts.push(autoEvent);
  return drafts;
}

function nextStrategyState(run: LiveLapRun, current: SnapshotCurrent, damage: DamageTrack | null, damageState: DamageState | null, changeView: StrategyChangeView): StrategyStateJson {
  const { auto, execution } = run;
  return {
    current,
    pitStops: execution ? execution.stops : run.noPlanStops,
    processedVisits: [...run.processedVisits],
    damage,
    damageState,
    changeView,
    ...(auto.stored ? { auto: auto.stored } : {}),
  };
}

function publishLiveLap(run: LiveLapRun, events: PipelineEvent<StrategyEventPayload>[]): void {
  publishStrategyEvents(events);
  if (!run.replacementPlan) return;
  const { gameId } = run.session;
  publishRacePlansChanged(gameId);
  wsManager.broadcastNotification({ type: "race-plans-updated", gameId });
}

async function processLiveLapInternal(input: LiveLapInput, latest: boolean): Promise<LiveOptimization | undefined> {
  const run = await startLiveLap(input);
  if (!run) return undefined;
  const { session, stateJson } = run;
  await recordNewVisits(run);

  const current = updateCurrentState(stateJson.current, input, run.stopVisit);
  const stops = run.execution?.stops ?? run.noPlanStops;
  const entries = run.execution?.pitLaneEntries ?? await loadPitLaneEntries(input.sessionId);
  const evidence = await getPaceEvidence({ gameId: session.gameId, carId: session.carId, trackId: session.trackId, pi: session.pi }, { sessionId: input.sessionId });
  if (await completeMeasurement(input.sessionId, session, input, stops, entries, current)) run.executionChanged = true;

  const damage = trackLapDamage(run, evidence);
  await adjustPlan(run, latest, current, evidence, damage.state);

  const { execution } = run;
  const damageState = withRepairAdvice(damage.state, run.activePlan, execution);
  if (execution) finishExecution(run, execution, entries, damageState);
  const changeView = strategyChangeView({ execution, damage: damageState, wetness: current.wetness, entries });
  const drafts = detectLapEvents(run, changeView, damageState, stops, entries);
  const nextState = nextStrategyState(run, current, damage.track, damageState, changeView);
  const events = await persistLiveLap(run, nextState, drafts, stops, entries);
  if (!events) return undefined;
  publishLiveLap(run, events);
  return run.optimization;
}

interface LapTaskQueue<T> {
  push(item: T): Promise<void>;
  flush(): Promise<void>;
}

/**
 * Every lap runs in order (pit visits are per lap); `latest` is false while a newer lap waits, so optimiser work coalesces to the newest lap.
 * `settle` runs after a lap only when no newer lap waits, even if that lap failed.
 */
export function createLapTaskQueue<T, R = void>(
  run: (item: T, latest: boolean) => Promise<R>,
  settle?: (item: T, result: R | undefined) => Promise<void>,
): LapTaskQueue<T> {
  const pending: { item: T; done: () => void }[] = [];
  let draining: Promise<void> | null = null;
  const drain = async (): Promise<void> => {
    await Promise.resolve();
    while (pending.length > 0) {
      const next = pending.shift()!;
      let result: R | undefined;
      try {
        result = await run(next.item, pending.length === 0);
      } finally {
        try {
          if (pending.length === 0) await settle?.(next.item, result);
        } finally {
          next.done();
        }
      }
    }
  };
  const schedule = (): void => {
    if (draining) return;
    draining = drain().finally(() => {
      draining = null;
      if (pending.length > 0) schedule();
    });
  };
  return {
    push(item: T): Promise<void> {
      const waiter = Promise.withResolvers<void>();
      pending.push({ item, done: waiter.resolve });
      schedule();
      return waiter.promise;
    },
    async flush(): Promise<void> {
      while (draining) await draining;
    },
  };
}

const liveLapQueues = new Map<number, LapTaskQueue<LiveLapInput>>();

function liveLapQueue(sessionId: number): LapTaskQueue<LiveLapInput> {
  let queue = liveLapQueues.get(sessionId);
  if (!queue) {
    queue = createLapTaskQueue(async (input, latest) => {
      try {
        return await processLiveLapInternal(input, latest);
      } catch (error) {
        console.error("[Strategy] Live race plan execution unavailable:", error);
        return undefined;
      }
    }, async (input, optimization) => {
      if (activeLiveSessionId !== input.sessionId) return;
      try {
        notifySnapshot(input.sessionId, await readRaceStrategySnapshot(input.sessionId, optimization));
      } catch (error) {
        console.error("[Strategy] Live race strategy snapshot unavailable:", error);
      }
    });
    liveLapQueues.set(sessionId, queue);
  }
  return queue;
}

export function processLiveLap(input: LiveLapInput): Promise<void> {
  return liveLapQueue(input.sessionId).push(input);
}

export async function flushLiveStrategyQueue(sessionId?: number): Promise<void> {
  const entries = sessionId == null ? [...liveLapQueues.entries()] : [...liveLapQueues.entries()].filter(([id]) => id === sessionId);
  for (const [, queue] of entries) await queue.flush();
}

export async function getRacePlanExecution(sessionId: number): Promise<RacePlanExecution | null> {
  await flushLiveStrategyQueue(sessionId);
  return readRacePlanExecution(sessionId);
}

async function readRacePlanExecution(sessionId: number): Promise<RacePlanExecution | null> {
  const session = await loadSession(sessionId);
  if (!session) return null;
  const plan = await getSessionRaceStrategy(sessionId);
  const row = await loadExecution(sessionId);
  if (!row) return null;
  const applies = plan && plan.plan.gameId === session.gameId && plan.plan.carId === session.carId && plan.plan.trackId === session.trackId
    && (session.gameId !== "fm-2023" || session.pi == null || plan.plan.pi === session.pi);
  if (!applies) return null;
  const entries = await loadPitLaneEntries(sessionId);
  const stops = row.state.stops.map((stop) => ({ ...stop }));
  return { ...row.state, sessionId, executionRevision: row.executionRevision, planUpdatedAt: row.planUpdatedAt, planId: row.planId, pitLaneEntries: entries, stops };
}

export async function getRaceStrategySnapshot(sessionId: number): Promise<RaceStrategySnapshot> {
  await flushLiveStrategyQueue(sessionId);
  return readRaceStrategySnapshot(sessionId);
}

async function readRaceStrategySnapshot(sessionId: number, reusable?: LiveOptimization): Promise<RaceStrategySnapshot> {
  const session = await loadSession(sessionId);
  if (!session) throw new Error("Session not found");
  const execution = await readRacePlanExecution(sessionId);
  const strategy = await getSessionRaceStrategy(sessionId);
  const plan = strategy && strategy.plan.gameId === session.gameId && strategy.plan.carId === session.carId && strategy.plan.trackId === session.trackId
    ? strategy.plan : null;
  const stateRow = await loadStateRow(sessionId);
  const entries = await loadPitLaneEntries(sessionId);
  let current: SnapshotCurrent = stateRow.state.current ?? {
    fuel: null,
    wear: [...EMPTY_WEAR],
    fittedCompounds: [...EMPTY_COMPOUNDS],
    tyreAgeLaps: [null, null, null, null],
    wetness: "unknown",
  };
  if (!stateRow.state.current) {
    const cond = await client.execute({
      sql: `SELECT lc.fuel_end, lc.wear_end, lc.compounds, lc.wetness, l.lap_number
        FROM lap_conditions lc JOIN laps l ON l.id = lc.lap_id WHERE lc.session_id = ? ORDER BY l.lap_number DESC LIMIT 1`,
      args: [sessionId],
    });
    const row = cond.rows[0];
    if (row) {
      current = {
        fuel: row.fuel_end == null ? null : Number(row.fuel_end),
        wear: row.wear_end ? JSON.parse(String(row.wear_end)) as FourWheels<number | null> : [...EMPTY_WEAR],
        fittedCompounds: row.compounds ? JSON.parse(String(row.compounds)) as FourWheels<string | null> : [...EMPTY_COMPOUNDS],
        tyreAgeLaps: [null, null, null, null],
        wetness: row.wetness ? String(row.wetness) as WetnessBucket : "unknown",
      };
    }
  }
  const paceEvidence = await getPaceEvidence({ gameId: session.gameId, carId: session.carId, trackId: session.trackId, pi: session.pi }, { sessionId });
  let options: RankedPlan[] = [];
  if (plan) {
    try {
      const context = await loadOptimizeContext(plan, sessionId, session.gameId, current);
      const input = cleanPlanInput(plan, current.wetness, current.pitWindowIdealLap ?? null);
      const rates = await fallbackRates(sessionId, plan, current, stateRow.lap);
      const { result } = optimizeLivePlan(
        { ...input, baseline: context.evidence.baseline, rates: { fuelPerLap: supportsRaceRefueling(session.gameId) ? rates.fuelPerLap : null, wearPerLap: liveWearRates(plan, paceEvidence, rates.wearPerLap) } },
        context,
        optimizerState(current, stateRow.lap, execution?.stops.length ?? 0, stateRow.state.damageState ?? null),
        reusable,
      );
      if (result.ok) options = result.plans;
    } catch {
      options = [];
    }
  }
  const stops = execution?.stops ?? stateRow.state.pitStops ?? [];
  const minPitStops = plan?.minPitStops ?? defaultMinPitStops(session.gameId, plan?.totalLaps ?? 0, current.pitWindowIdealLap ?? null);
  const maxPitStops = plan?.maxPitStops ?? null;
  const { pitWindowIdealLap: _pitWindowIdealLap, ...publishedCurrent } = current;
  return {
    sessionId,
    generatedAt: new Date().toISOString(),
    lap: stateRow.lap,
    revision: Math.max(1, stateRow.revision),
    current: publishedCurrent,
    plan,
    execution,
    options,
    limits: { minPitStops, maxPitStops, stopsMade: stops.length },
    pitStops: stops,
    pitLaneEntries: entries,
    damage: stateRow.state.damageState ?? null,
    paceEvidence,
    autoPlan: await autoPlanSnapshotStatus({
      live: activeLiveSessionId === sessionId,
      session,
      sessionPlan: plan,
      stored: stateRow.state.auto ?? null,
    }),
  };
}

export async function adoptRecalculatedPlan(planId: string, request: { sessionId: number; executionRevision: number; planUpdatedAt: string }): Promise<RacePlan> {
  const row = await loadExecution(request.sessionId);
  if (!row) throw new RacePlanNotFoundError();
  if (row.executionRevision !== request.executionRevision || row.planUpdatedAt !== request.planUpdatedAt) {
    throw new RacePlanExecutionConflictError("Recalculated plan is stale");
  }
  const execution = row.state;
  if (execution.planId !== planId) throw new RacePlanNotFoundError();
  if (!execution.recalculated || execution.active !== "recalculated") {
    throw new RacePlanExecutionConflictError("No recalculated plan is available");
  }
  const plan = await getRacePlan(planId);
  const session = await loadSession(request.sessionId);
  if (!session) throw new RacePlanNotFoundError();
  const recommended = execution.recalculated;
  const prefixStops = execution.stops;
  const basis = execution.liveFinishLap != null && plan.raceLength?.mode === "time"
    ? livePlanFor(plan, { finishLap: execution.liveFinishLap, averageLapSeconds: plan.raceLength.averageLapSeconds })
    : plan;
  const combined = combineStints(prefixStops, plan, basis, recommended.stints);
  const parsedInput = RacePlanInputSchema.parse({
    ...cleanPlanInput(basis, plan.weather === "dry" ? "dry" : plan.weather === "wet" ? "wet" : "unknown"),
    stints: combined,
  });
  const now = new Date().toISOString();
  const updated = RacePlanSchema.parse({
    ...parsedInput,
    id: plan.id,
    createdAt: plan.createdAt,
    updatedAt: now,
    stints: parsedInput.stints.map((stint) => ({ ...stint, evidence: null, baseline: null })),
    projection: recommended.projection,
    derivedFrom: plan.derivedFrom ?? null,
    ...(plan.origin ? { origin: plan.origin } : {}),
  });
  const futureStops = recommended.stints.slice(0, -1).map((stint) => stint.endLap);
  const nextExecution: RacePlanExecution = {
    ...execution,
    planUpdatedAt: now,
    executionRevision: execution.executionRevision + 1,
    active: "planned",
    recalculated: null,
    boxSuggestion: null,
    remainingStopLaps: futureStops,
  };
  const stateRow = await loadStateRow(request.sessionId);
  const nextRevision = stateRow.revision + 1;
  let adoptedEvents: PipelineEvent<StrategyEventPayload>[] = [];
  await withDatabaseWrite(() => withDatabaseTransaction(async (tx) => {
    await tx.execute({
      sql: `UPDATE race_plans SET updated_at = ?, payload = ?, derived_from = ? WHERE id = ?`,
      args: [now, JSON.stringify(updated), updated.derivedFrom ? JSON.stringify(updated.derivedFrom) : null, plan.id],
    });
    await tx.execute({
      sql: "UPDATE session_race_plans SET captured_at = ?, payload = ? WHERE session_id = ? AND plan_id = ?",
      args: [now, JSON.stringify(updated), request.sessionId, plan.id],
    });
    await persistExecutionRow(request.sessionId, nextExecution, now, tx);
    const view = stateRow.state.changeView;
    await saveStateRow(request.sessionId, nextRevision, stateRow.lap, view ? { ...stateRow.state, changeView: { ...view, active: "planned", boxLap: null } } : stateRow.state, now, tx);
    adoptedEvents = await recordStrategyEvents(request.sessionId, [{
      lap: stateRow.lap,
      at: now,
      eventKey: "plan-adopted",
      severity: "info",
      payload: { planId: plan.id, executionRevision: nextExecution.executionRevision, nextStopLap: upcomingStopLaps(nextExecution)[0] ?? null, remainingStops: upcomingStopLaps(nextExecution).length },
      dedupeKey: `plan-adopted:${plan.id}:${nextExecution.executionRevision}`,
    }], tx);
  }));
  publishStrategyEvents(adoptedEvents);
  invalidatePaceEvidence({ gameId: plan.gameId, carId: plan.carId, trackId: plan.trackId, pi: plan.pi });
  publishRacePlansChanged(plan.gameId);
  wsManager.broadcastNotification({ type: "race-plans-updated", gameId: plan.gameId });
  notifySnapshot(request.sessionId, await getRaceStrategySnapshot(request.sessionId));
  return updated;
}

export async function refreshLiveSnapshotForPlan(planId: string): Promise<void> {
  const sessionId = activeLiveSessionId;
  if (sessionId == null) return;
  const linked = await client.execute({ sql: "SELECT 1 FROM session_race_plans WHERE session_id = ? AND plan_id = ?", args: [sessionId, planId] });
  if (!linked.rows.length) return;
  const stateRow = await loadStateRow(sessionId);
  await saveStateRow(sessionId, Math.max(stateRow.revision, 1) + 1, stateRow.lap, stateRow.state, new Date().toISOString());
  notifySnapshot(sessionId, await readRaceStrategySnapshot(sessionId));
}

export async function reanchorPlanOnSwitch(plan: RacePlan, execution: RacePlanExecution): Promise<RacePlanExecution> {
  const originalStops = plan.stints.slice(0, -1).map((stint) => stint.endLap);
  const actualStops = execution.stops;
  if (plan.id === execution.originalPlanId) {
    const usedStops = Math.min(actualStops.length, originalStops.length);
    let shift = 0;
    for (let index = 0; index < usedStops; index++) shift += actualStops[index]!.lap - originalStops[index]!;
    const remaining = originalStops.slice(usedStops).map((lap) => lap + shift);
    return {
      ...execution,
      planId: plan.id,
      planUpdatedAt: plan.updatedAt,
      executionRevision: execution.executionRevision + 1,
      currentPlanStintIndex: Math.min(plan.stints.length - 1, actualStops.length),
      remainingStopLaps: remaining,
      active: actualStops.length > 0 ? "re-anchored" : "planned",
      recalculated: null,
      boxSuggestion: null,
    };
  }
  const prefixCount = actualStops.length;
  const futureStops = plan.stints.slice(prefixCount, -1).map((stint) => stint.endLap);
  return {
    ...execution,
    planId: plan.id,
    planUpdatedAt: plan.updatedAt,
    executionRevision: execution.executionRevision + 1,
    currentPlanStintIndex: Math.min(plan.stints.length - 1, prefixCount),
    remainingStopLaps: futureStops,
    active: "planned",
    recalculated: null,
    boxSuggestion: null,
  };
}

export async function switchSessionPlanOnActiveChange(scope: { sessionId: number; driverKey: string; gameId: GameId; carId: string; trackId: string; pi: number | null }): Promise<boolean> {
  const plan = await loadActiveRacePlan(scope);
  if (!plan) return false;
  if (plan.gameId !== scope.gameId || plan.carId !== scope.carId || plan.trackId !== scope.trackId) return false;
  if (scope.gameId === "fm-2023" && scope.pi != null && plan.pi !== scope.pi) return false;
  const current = await client.execute({ sql: "SELECT plan_id FROM session_race_plans WHERE session_id = ?", args: [scope.sessionId] });
  const existingPlanId = current.rows[0]?.plan_id == null ? null : String(current.rows[0].plan_id);
  const now = new Date().toISOString();
  if (existingPlanId == null) {
    await withDatabaseWrite(() => withDatabaseTransaction(async (tx) => {
      await tx.execute({
        sql: `INSERT INTO session_race_plans(session_id, plan_id, driver_key, captured_at, payload) VALUES(?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET plan_id=excluded.plan_id, driver_key=excluded.driver_key, captured_at=excluded.captured_at, payload=excluded.payload
          WHERE json_extract(session_race_plans.payload, '$.origin') = 'auto'`,
        args: [scope.sessionId, plan.id, scope.driverKey, now, JSON.stringify(plan)],
      });
      await advanceSnapshotRevision(scope.sessionId, now, tx);
    }));
    notifySnapshot(scope.sessionId, await getRaceStrategySnapshot(scope.sessionId));
    return true;
  }
  if (existingPlanId === plan.id) return false;
  const executionRow = await loadExecution(scope.sessionId);
  let nextExecution: RacePlanExecution | null = null;
  if (executionRow) {
    if (executionRow.state.planId === plan.id) {
      await withDatabaseWrite(() => withDatabaseTransaction(async (tx) => {
        await tx.execute({ sql: "UPDATE session_race_plans SET payload = ?, captured_at = ? WHERE session_id = ?", args: [JSON.stringify(plan), now, scope.sessionId] });
        await advanceSnapshotRevision(scope.sessionId, now, tx);
      }));
      notifySnapshot(scope.sessionId, await getRaceStrategySnapshot(scope.sessionId));
      return true;
    }
    nextExecution = await reanchorPlanOnSwitch(plan, executionRow.state);
  }
  let switchedEvents: PipelineEvent<StrategyEventPayload>[] = [];
  await withDatabaseWrite(() => withDatabaseTransaction(async (tx) => {
    await tx.execute({
      sql: "UPDATE session_race_plans SET plan_id = ?, driver_key = ?, captured_at = ?, payload = ? WHERE session_id = ?",
      args: [plan.id, scope.driverKey, now, JSON.stringify(plan), scope.sessionId],
    });
    if (nextExecution) {
      await persistExecutionRow(scope.sessionId, nextExecution, now, tx);
      const stateRow = await loadStateRow(scope.sessionId, tx);
      const view = stateRow.state.changeView;
      await saveStateRow(scope.sessionId, Math.max(1, stateRow.revision) + 1, stateRow.lap, view ? { ...stateRow.state, changeView: { ...view, planId: nextExecution.planId, active: nextExecution.active, boxLap: null } } : stateRow.state, now, tx);
      switchedEvents = await recordStrategyEvents(scope.sessionId, [{
        lap: stateRow.lap,
        at: now,
        eventKey: "plan-switched",
        severity: "info",
        payload: { planId: plan.id },
        dedupeKey: `plan-switched:${plan.id}:${nextExecution.executionRevision}`,
      }], tx);
    } else {
      await advanceSnapshotRevision(scope.sessionId, now, tx);
    }
  }));
  publishStrategyEvents(switchedEvents);
  notifySnapshot(scope.sessionId, await getRaceStrategySnapshot(scope.sessionId));
  return true;
}
