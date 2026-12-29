import type { FourWheels } from "@raceiq/shared/racing/live/strategy";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { TELEMETRY_DERIVATION_VERSION } from "@raceiq/telemetry-core/telemetry/derivations/builtins";
import { TELEMETRY_PARSER_VERSIONS, TELEMETRY_RESOLVER_VERSION } from "@raceiq/shared/telemetry/resolver/versions";
import type { Transaction } from "@libsql/client";
import { and, eq, exists, notInArray, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { STATIC_LAP_ANALYSIS_VERSION } from "@raceiq/backend-core/lap-analysis/insights";
import { LAP_METRICS_ALGO_VERSION } from "@raceiq/backend-core/lap-analysis/metrics";
import { client, readClient, readDb } from "@raceiq/db";
import { recordingPasses, sessions } from "@raceiq/db/schema";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import type { PitStopMeasurement, WetnessBucket } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { STRATEGY_ALGORITHM_VERSION } from "./lap-metrics";
import { strategyContext, wetnessBucket } from "./strategy-context";

/** Older releases saved one version for every game. The F1 part stays as it was then, so the rows of the other games remain current. */
const SHARED_VERSION = `lap-conditions-v1:${TELEMETRY_PARSER_VERSIONS["fm-2023"]}.f1-2025-udp@2.${TELEMETRY_PARSER_VERSIONS.acc}.${TELEMETRY_PARSER_VERSIONS["ac-evo"]}.${TELEMETRY_PARSER_VERSIONS.iracing}.${TELEMETRY_PARSER_VERSIONS.lmu}:${TELEMETRY_RESOLVER_VERSION}:${TELEMETRY_DERIVATION_VERSION}`;
const F1_VERSION = `lap-conditions-v1:${TELEMETRY_PARSER_VERSIONS["f1-2025"]}:${TELEMETRY_RESOLVER_VERSION}:${TELEMETRY_DERIVATION_VERSION}`;

export function lapConditionsVersion(gameId: GameId): string {
  return gameId === "f1-2025" ? F1_VERSION : SHARED_VERSION;
}

/** The version a lap's conditions need, for queries that join `sessions` as the given table. */
export function currentLapConditionsVersion(sessionGameId: SQLWrapper): SQL<string> {
  return sql<string>`CASE ${sessionGameId} WHEN 'f1-2025' THEN ${F1_VERSION} ELSE ${SHARED_VERSION} END`;
}

/** Changes whenever F1 recordings must be read again, for their storage format or for what is worked out from them. */
export const F1_RECORDING_PASS_VERSION = `compact-1:${F1_VERSION}:${STRATEGY_ALGORITHM_VERSION}:insights-${STATIC_LAP_ANALYSIS_VERSION}.${LAP_METRICS_ALGO_VERSION}`;

/** Sessions a backfill must handle itself. The recording pass handles these games, except where it could not read the recording. */
export function notLeftToRecordingPass(games: readonly GameId[]): SQL | undefined {
  if (games.length === 0) return undefined;
  return or(notInArray(sessions.gameId, [...games]), exists(readDb.select({ value: sql`1` }).from(recordingPasses).where(and(
    eq(recordingPasses.sessionId, sessions.id), eq(recordingPasses.version, F1_RECORDING_PASS_VERSION), eq(recordingPasses.outcome, "failed"),
  ))));
}

export const ACTIVE_CAPTURE_STATUSES = ["recording", "finalizing", "recovering"] as const;
const wearChannels = ["TireWearFL", "TireWearFR", "TireWearRL", "TireWearRR"] as const;

interface LapConditionSample {
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
  compounds: FourWheels<string | null>;
  wetness: WetnessBucket;
  fuelStart: number | null;
  fuelEnd: number | null;
  fuelUnit: "L" | "tankFraction";
  wearStart: FourWheels<number | null>;
  wearEnd: FourWheels<number | null>;
}

interface LapConditionsIdentity {
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
}

export interface LapConditionsWrite {
  lapId: number;
  sessionId: number;
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
  lapSeconds: number;
  valid: boolean;
  classification: LapClassification | null;
  compounds: FourWheels<string | null> | null;
  wetness: WetnessBucket | null;
  fuelStart: number | null;
  fuelEnd: number | null;
  fuelUnit: "L" | "tankFraction" | null;
  wearStart: FourWheels<number | null> | null;
  wearEnd: FourWheels<number | null> | null;
  recordedAt: string;
  status: "ok" | "unavailable";
  derivationVersion: string;
  damaged: boolean;
}

export interface PitStopMeasurementWrite {
  sessionId: number;
  lap: number;
  gameId: GameId;
  carId: string;
  trackId: string;
  pi: number | null;
  measured: PitStopMeasurement;
  fuelAdded: number | null;
  tyresChanged: FourWheels<boolean | null> | null;
  energyAdded: number | null;
  recordedAt: string;
}

function finiteNumber(value: number | undefined): number | null {
  return value != null && Number.isFinite(value) ? value : null;
}

function fuelValue(packet: TelemetryPacket, fuelUnit: "L" | "tankFraction"): number | null {
  const fuel = finiteNumber(packet.Fuel);
  if (fuel === null || fuel < 0) return null;
  return fuelUnit === "tankFraction" && fuel > 1 ? null : fuel;
}

function wearValue(packet: TelemetryPacket, channel: typeof wearChannels[number]): number | null {
  const value = finiteNumber(packet[channel]);
  return value !== null && value >= 0 && value <= 1 ? value : null;
}

function wearWheels(packet: TelemetryPacket): FourWheels<number | null> {
  return wearChannels.map((channel) => wearValue(packet, channel)) as FourWheels<number | null>;
}

export function sampleLapConditions(packets: readonly TelemetryPacket[]): LapConditionSample | null {
  const first = packets[0];
  const last = packets[packets.length - 1];
  if (!first || !last) return null;
  const identity = strategyContext(last);
  const fuelUnit = identity.fuelUnit;
  return {
    gameId: identity.gameId,
    carId: identity.carId,
    trackId: identity.trackId,
    pi: identity.pi,
    compounds: identity.compounds,
    wetness: wetnessBucket(last),
    fuelStart: fuelValue(first, fuelUnit),
    fuelEnd: fuelValue(last, fuelUnit),
    fuelUnit,
    wearStart: wearWheels(first),
    wearEnd: wearWheels(last),
  };
}

export function buildLapConditions(input: {
  lapId: number;
  sessionId: number;
  lapSeconds: number;
  valid: boolean;
  classification: LapClassification | null;
  recordedAt: string;
  identity: LapConditionsIdentity;
  sample: LapConditionSample | null;
  derivationVersion?: string;
  damaged?: boolean;
}): LapConditionsWrite {
  const identity = input.sample
    ? { gameId: input.sample.gameId, carId: input.sample.carId, trackId: input.sample.trackId, pi: input.sample.pi }
    : input.identity;
  return {
    lapId: input.lapId,
    sessionId: input.sessionId,
    ...identity,
    lapSeconds: input.lapSeconds,
    valid: input.valid,
    classification: input.classification,
    compounds: input.sample?.compounds ?? null,
    wetness: input.sample?.wetness ?? null,
    fuelStart: input.sample?.fuelStart ?? null,
    fuelEnd: input.sample?.fuelEnd ?? null,
    fuelUnit: input.sample?.fuelUnit ?? null,
    wearStart: input.sample?.wearStart ?? null,
    wearEnd: input.sample?.wearEnd ?? null,
    recordedAt: input.recordedAt,
    status: input.sample ? "ok" : "unavailable",
    derivationVersion: input.derivationVersion ?? lapConditionsVersion(identity.gameId),
    damaged: input.damaged ?? false,
  };
}

export function isoTimestamp(value: string | null | undefined): string {
  if (!value) return new Date().toISOString();
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  return Number.isFinite(date.getTime()) ? date.toISOString() : new Date().toISOString();
}

type StatementExecutor = Pick<Transaction, "execute">;

export async function saveLapConditions(input: LapConditionsWrite): Promise<void> {
  await withDatabaseWrite(() => writeLapConditions(client, input));
}

export async function writeLapConditions(executor: StatementExecutor, input: LapConditionsWrite): Promise<void> {
  await executor.execute({
    sql: `INSERT INTO lap_conditions(
      lap_id, session_id, game_id, car_id, track_id, pi, lap_seconds, valid, classification,
      compounds, wetness, fuel_start, fuel_end, fuel_unit, wear_start, wear_end,
      recorded_at, status, derivation_version, damaged
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(lap_id) DO UPDATE SET
      session_id=excluded.session_id, game_id=excluded.game_id, car_id=excluded.car_id,
      track_id=excluded.track_id, pi=excluded.pi, lap_seconds=excluded.lap_seconds,
      valid=excluded.valid, classification=excluded.classification, compounds=excluded.compounds,
      wetness=excluded.wetness, fuel_start=excluded.fuel_start, fuel_end=excluded.fuel_end,
      fuel_unit=excluded.fuel_unit, wear_start=excluded.wear_start, wear_end=excluded.wear_end,
      recorded_at=excluded.recorded_at, status=excluded.status,
      derivation_version=excluded.derivation_version, damaged=excluded.damaged`,
    args: [
      input.lapId, input.sessionId, input.gameId, input.carId, input.trackId, input.pi,
      input.lapSeconds, input.valid ? 1 : 0, input.classification,
      input.compounds ? JSON.stringify(input.compounds) : null,
      input.wetness,
      input.fuelStart, input.fuelEnd, input.fuelUnit,
      input.wearStart ? JSON.stringify(input.wearStart) : null,
      input.wearEnd ? JSON.stringify(input.wearEnd) : null,
      input.recordedAt, input.status, input.derivationVersion, input.damaged ? 1 : 0,
    ],
  });
}

export async function savePitStopMeasurement(input: PitStopMeasurementWrite): Promise<void> {
  await withDatabaseWrite(() => writePitStopMeasurement(client, input));
}

export async function writePitStopMeasurement(executor: StatementExecutor, input: PitStopMeasurementWrite): Promise<void> {
  const measured = input.measured;
  await executor.execute({
    sql: `INSERT INTO pit_stop_measurements(
      session_id, lap, game_id, car_id, track_id, pi,
      reference_lap_seconds, reference_source, in_lap_seconds, out_lap_seconds,
      in_lap_loss_seconds, out_lap_loss_seconds, stationary_seconds, stationary_in,
      total_loss_seconds, fuel_added, tyres_changed, energy_added, recorded_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(session_id, lap) DO UPDATE SET
      game_id=excluded.game_id, car_id=excluded.car_id, track_id=excluded.track_id,
      pi=excluded.pi, reference_lap_seconds=excluded.reference_lap_seconds,
      reference_source=excluded.reference_source, in_lap_seconds=excluded.in_lap_seconds,
      out_lap_seconds=excluded.out_lap_seconds, in_lap_loss_seconds=excluded.in_lap_loss_seconds,
      out_lap_loss_seconds=excluded.out_lap_loss_seconds,
      stationary_seconds=excluded.stationary_seconds, stationary_in=excluded.stationary_in,
      total_loss_seconds=excluded.total_loss_seconds, fuel_added=excluded.fuel_added,
      tyres_changed=excluded.tyres_changed, energy_added=excluded.energy_added,
      recorded_at=excluded.recorded_at`,
    args: [
      input.sessionId, input.lap, input.gameId, input.carId, input.trackId, input.pi,
      measured.referenceLapSeconds, measured.referenceSource, measured.inLapSeconds, measured.outLapSeconds,
      measured.inLapLossSeconds, measured.outLapLossSeconds, measured.stationarySeconds, measured.stationaryIn,
      measured.totalLossSeconds, input.fuelAdded,
      input.tyresChanged ? JSON.stringify(input.tyresChanged) : null,
      input.energyAdded, input.recordedAt,
    ],
  });
}

export async function getLapConditionsBackfillProgress(): Promise<{ pending: number; done: boolean }> {
  const activePlaceholders = ACTIVE_CAPTURE_STATUSES.map(() => "?").join(",");
  const result = await readClient.execute({
    sql: `SELECT COUNT(*) AS pending
      FROM laps l
      JOIN sessions s ON s.id = l.session_id
      WHERE NOT EXISTS (
        SELECT 1 FROM lap_conditions c
        WHERE c.lap_id = l.id AND c.derivation_version = CASE s.game_id WHEN 'f1-2025' THEN ? ELSE ? END
      )
      AND NOT EXISTS (
        SELECT 1 FROM recording_passes p WHERE p.session_id = s.id AND p.version = ? AND p.outcome <> 'failed'
      )
      AND NOT EXISTS (
        SELECT 1 FROM live_captures lc
        WHERE lc.session_id = s.id AND lc.status IN (${activePlaceholders})
      )`,
    args: [F1_VERSION, SHARED_VERSION, F1_RECORDING_PASS_VERSION, ...ACTIVE_CAPTURE_STATUSES],
  });
  const pending = Number(result.rows[0]?.pending ?? 0);
  return { pending, done: pending === 0 };
}

export async function getLapConditions(lapId: number): Promise<LapConditionsWrite | null> {
  const result = await readClient.execute({ sql: "SELECT * FROM lap_conditions WHERE lap_id = ?", args: [lapId] });
  const row = result.rows[0];
  if (!row) return null;
  return {
    lapId: Number(row.lap_id),
    sessionId: Number(row.session_id),
    gameId: row.game_id as GameId,
    carId: String(row.car_id),
    trackId: String(row.track_id),
    pi: row.pi === null ? null : Number(row.pi),
    lapSeconds: Number(row.lap_seconds),
    valid: Number(row.valid) === 1,
    classification: row.classification as LapClassification | null,
    compounds: row.compounds ? JSON.parse(String(row.compounds)) as FourWheels<string | null> : null,
    wetness: row.wetness as WetnessBucket | null,
    fuelStart: row.fuel_start === null ? null : Number(row.fuel_start),
    fuelEnd: row.fuel_end === null ? null : Number(row.fuel_end),
    fuelUnit: row.fuel_unit as "L" | "tankFraction" | null,
    wearStart: row.wear_start ? JSON.parse(String(row.wear_start)) as FourWheels<number | null> : null,
    wearEnd: row.wear_end ? JSON.parse(String(row.wear_end)) as FourWheels<number | null> : null,
    recordedAt: String(row.recorded_at),
    status: String(row.status) as "ok" | "unavailable",
    derivationVersion: String(row.derivation_version),
    damaged: Number(row.damaged) === 1,
  };
}
