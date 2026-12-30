import type { Transaction } from "@libsql/client";
import { and, asc, desc, eq, exists, inArray, isNull, notExists, sql } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { readDb } from "@raceiq/db";
import { lapConditions, laps, liveCaptures, sessions } from "@raceiq/db/schema";
import { getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { lapDamage } from "./damage-cost";
import { classifyPitCycleLap, forzaPitTransitionEvidence } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { fuelRefillThreshold } from "./lap-metrics";
import {
  ACTIVE_CAPTURE_STATUSES,
  buildLapConditions,
  isoTimestamp,
  currentLapConditionsVersion,
  lapConditionsVersion,
  notLeftToRecordingPass,
  sampleLapConditions,
  saveLapConditions,
  savePitStopMeasurement,
  writeLapConditions,
  writePitStopMeasurement,
  type LapConditionsWrite,
  type PitStopMeasurementWrite,
} from "./lap-conditions-queries";
import { measurePitStop } from "./pit-stop-measurement";
import { clearPaceEvidenceCache, getPaceEvidence, getUncommittedPaceCells, paceModelLapSeconds, type PaceLapQuery } from "./pace-evidence";
import { strategyBoundary, StrategyBoundary, strategyContext, strategyPitState, tyresChanged } from "./strategy-context";

interface LapConditionsBackfillCounts {
  scanned: number;
  written: number;
  unavailable: number;
  pitStops: number;
  failed: number;
}

interface SessionRow {
  id: number;
  gameId: GameId;
  carId: string;
  trackId: string;
  rawFile: string | null;
  source: string | null;
  captureManifestFile: string | null;
  captureArchiveFile: string | null;
  captureLayoutVersion: number | null;
}

interface LapRow {
  id: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  classification: LapClassification | null;
  createdAt: string;
  pi: number | null;
  rawByteOffset: number | null;
  rawFrameCount: number | null;
  captureChunkId: string | null;
  conditionLapId: number | null;
  conditionVersion: string | null;
  hasMeasurement: boolean | number;
}

interface SessionLap extends LapRow {
  packets: TelemetryPacket[];
  cycle: "in" | "out" | "pit" | null;
}

type LapSummary = Pick<SessionLap, "lapTime" | "isValid" | "classification" | "cycle">;

interface PitStopDraft {
  write: Omit<PitStopMeasurementWrite, "measured">;
  measurement: Omit<Parameters<typeof measurePitStop>[0], "paceModelLapSeconds">;
  paceQuery: PaceLapQuery | null;
}

const STATIONARY_SPEED_MPS = 0.5;

function lapHasFrames(session: SessionRow, lap: LapRow): boolean {
  if (session.captureLayoutVersion != null) {
    if (!lap.captureChunkId) return false;
    if (session.captureLayoutVersion === 1) return session.captureManifestFile != null;
    if (session.captureLayoutVersion === 2) return session.captureManifestFile != null && session.captureArchiveFile != null;
    return session.captureLayoutVersion === 3;
  }
  return session.rawFile != null && !session.rawFile.endsWith("manifest.json")
    && lap.rawByteOffset != null && (lap.rawFrameCount ?? 0) > 0;
}

function candidateSessionIds(excludedGames: readonly GameId[]) {
  return readDb.select({ id: sessions.id }).from(sessions).where(and(
    notLeftToRecordingPass(excludedGames),
    exists(readDb.select({ value: sql`1` }).from(laps).where(eq(laps.sessionId, sessions.id))),
    exists(readDb.select({ value: sql`1` }).from(laps).leftJoin(lapConditions, and(
      eq(lapConditions.lapId, laps.id),
      eq(lapConditions.derivationVersion, currentLapConditionsVersion(sessions.gameId)),
    )).where(and(eq(laps.sessionId, sessions.id), isNull(lapConditions.lapId)))),
    notExists(readDb.select({ value: sql`1` }).from(liveCaptures).where(and(
      eq(liveCaptures.sessionId, sessions.id),
      inArray(liveCaptures.status, [...ACTIVE_CAPTURE_STATUSES]),
    ))),
  )).orderBy(desc(sessions.createdAt), desc(sessions.id)).all();
}

function lapCycle(lap: Omit<SessionLap, "cycle">): SessionLap["cycle"] {
  if (lap.packets.length) {
    const cycle = classifyPitCycleLap(lap.packets);
    if (cycle === "inlap") return "in";
    if (cycle === "outlap") return "out";
    if (cycle === "pit lap") return "pit";
  }
  if (lap.classification === "in_lap") return "in";
  if (lap.classification === "out_lap") return "out";
  if (lap.classification === "pit_lap") return "pit";
  return null;
}

function detectPitVisit(inLap: SessionLap, outLap: SessionLap): boolean {
  const inCycle = inLap.cycle;
  const outCycle = outLap.cycle;
  const inSignal = inCycle === "in" || inCycle === "pit";
  const outSignal = outCycle === "out" || outCycle === "pit";
  const lastIn = inLap.packets.at(-1);
  const firstOut = outLap.packets[0];
  const pitBoundary = lastIn != null && firstOut != null && (
    (strategyBoundary(lastIn, firstOut) & StrategyBoundary.Pit) !== 0 ||
    forzaPitTransitionEvidence(lastIn, firstOut).detected
  );
  return (inSignal && outSignal) || pitBoundary;
}

function positiveFinite(value: number | undefined): number | null {
  return value != null && Number.isFinite(value) && value >= 0 ? value : null;
}

function chooseLapClock(packets: TelemetryPacket[], lapTime: number): (index: number) => number {
  const candidates = [
    packets.map((packet) => packet.CurrentRaceTime),
    packets.map((packet) => packet.TimestampMS / 1000),
    packets.map((packet) => packet.CurrentLap),
  ];
  for (const values of candidates) {
    if (values.length === 0 || !values.every((value) => Number.isFinite(value))) continue;
    if (values.length === 1) return () => 0;
    const first = values[0]!;
    const last = values[values.length - 1]!;
    const monotonic = values.every((value, index) => index === 0 || value >= values[index - 1]! - 1e-6);
    if (monotonic && last > first && last - first <= Math.max(lapTime * 4, 10)) {
      return (index) => values[index]! - first;
    }
  }
  return (index) => packets.length <= 1 ? 0 : (index / (packets.length - 1)) * lapTime;
}

export function stationaryInLap(
  packets: TelemetryPacket[],
  lapLabel: "in-lap" | "out-lap",
  lapTime: number,
  requirePitState: boolean,
): { seconds: number; label: "in-lap" | "out-lap" | null } {
  if (packets.length === 0) return { seconds: 0, label: null };
  const clock = chooseLapClock(packets, lapTime);
  let total = 0;
  let label: "in-lap" | "out-lap" | null = null;
  let longest = 0;
  for (let index = 0; index < packets.length;) {
    const speed = packets[index]!.Speed;
    if (!Number.isFinite(speed) || Math.abs(speed) > STATIONARY_SPEED_MPS) {
      index++;
      continue;
    }
    const startIndex = index;
    while (index < packets.length) {
      const current = packets[index]!;
      if (!Number.isFinite(current.Speed) || Math.abs(current.Speed) > STATIONARY_SPEED_MPS) break;
      index++;
    }
    const endIndex = index;
    const run = packets.slice(startIndex, endIndex);
    if (requirePitState && !run.some((packet) => strategyPitState(packet) === true)) continue;
    const start = clock(startIndex);
    const end = endIndex < packets.length ? clock(endIndex) : lapTime;
    const duration = Math.max(0, end - start);
    if (!requirePitState) {
      const midpoint = (start + end) / 2;
      if (lapLabel === "in-lap" && midpoint < lapTime * 0.5) continue;
      if (lapLabel === "out-lap" && midpoint > lapTime * 0.5) continue;
    }
    total += duration;
    if (duration > longest) {
      longest = duration;
      label = lapLabel;
    }
  }
  return { seconds: total, label };
}

function cleanStintLapSeconds(records: readonly LapSummary[], stopIndex: number, stopOutLapIndexes: Set<number>): number[] {
  const result: number[] = [];
  for (let index = stopIndex - 1; index >= 0; index--) {
    if (stopOutLapIndexes.has(index)) break;
    const lap = records[index]!;
    const cycle = lap.cycle;
    if (cycle === "out") break;
    if (cycle === "in" || cycle === "pit") continue;
    if (lap.classification === "grid_start" || lap.classification === "caution" || lap.classification === "reset") continue;
    if (lap.isValid && lap.lapTime > 0) result.push(lap.lapTime);
  }
  return result;
}

function paceQueryForInLap(packets: readonly TelemetryPacket[]): PaceLapQuery | null {
  const sample = sampleLapConditions(packets);
  if (!sample) return null;
  const wear = sample.wearStart.filter((value): value is number => value != null);
  return {
    compound: sample.compounds.find((compound) => compound != null) ?? null,
    wetness: sample.wetness,
    wear: wear.length ? Math.max(...wear) : null,
    fuel: sample.fuelStart,
  };
}

function pitBoundaryPackets(
  inLap: SessionLap,
  outLap: SessionLap,
): { before: TelemetryPacket; after: TelemetryPacket; hasPitSignal: boolean } | null {
  const packets = [...inLap.packets, ...outLap.packets];
  const hasPitSignal = packets.some((packet) => strategyPitState(packet) != null);
  const pitPackets = packets.filter((packet) => strategyPitState(packet) === true);
  const before = pitPackets[0] ?? inLap.packets.at(-1)!;
  const after = (pitPackets.length > 1 ? pitPackets.at(-1) : outLap.packets[0]) ?? before;
  if (!before || !after) return null;
  return { before, after, hasPitSignal };
}

function refillDelta(before: number | null, after: number | null, threshold: number): number | null {
  return before != null && after != null && after - before >= threshold ? after - before : null;
}

function pitStationary(
  inLap: SessionLap,
  outLap: SessionLap,
  hasPitSignal: boolean,
): Pick<PitStopDraft["measurement"], "stationarySeconds" | "stationaryIn"> {
  const inStationary = stationaryInLap(inLap.packets, "in-lap", inLap.lapTime, hasPitSignal);
  const outStationary = stationaryInLap(outLap.packets, "out-lap", outLap.lapTime, hasPitSignal);
  return {
    stationarySeconds: inStationary.seconds + outStationary.seconds,
    stationaryIn: inStationary.seconds >= outStationary.seconds
      ? (inStationary.label ?? "in-lap") : (outStationary.label ?? "out-lap"),
  };
}

function draftPitStop(
  session: SessionRow,
  inLap: SessionLap,
  outLap: SessionLap,
  cleanStintLaps: number[],
): PitStopDraft | null {
  const boundary = pitBoundaryPackets(inLap, outLap);
  if (!boundary) return null;
  const { before, after, hasPitSignal } = boundary;
  const beforeContext = strategyContext(before);
  const afterContext = strategyContext(after);
  const fuelAdded = refillDelta(positiveFinite(before.Fuel), positiveFinite(after.Fuel), fuelRefillThreshold(afterContext.fuelUnit));
  const energyAdded = refillDelta(positiveFinite(before.lmu?.virtualEnergy), positiveFinite(after.lmu?.virtualEnergy), 0.005);
  const changedTyres = tyresChanged(before, after, beforeContext.compounds, afterContext.compounds);
  const hasService = fuelAdded != null || energyAdded != null || changedTyres.some((value) => value === true);
  if (!hasService) return null;
  const { stationarySeconds, stationaryIn } = pitStationary(inLap, outLap, hasPitSignal);
  return {
    write: {
      sessionId: session.id,
      lap: inLap.lapNumber,
      gameId: session.gameId,
      carId: session.carId,
      trackId: session.trackId,
      pi: afterContext.pi ?? inLap.pi ?? null,
      fuelAdded,
      tyresChanged: changedTyres,
      energyAdded,
      recordedAt: isoTimestamp(outLap.createdAt),
    },
    measurement: {
      inLapSeconds: inLap.lapTime,
      outLapSeconds: outLap.lapTime,
      cleanStintLapSeconds: cleanStintLaps,
      stationarySeconds,
      stationaryIn,
    },
    paceQuery: paceQueryForInLap(inLap.packets),
  };
}

/** Yields laps in order. Split sessions decode one lap at a time so a long session never sits in memory whole. */
async function* readSessionLaps(session: SessionRow, rows: LapRow[]): AsyncGenerator<SessionLap> {
  // Unsplit recordings replay from the file start on every read, so they decode in one pass.
  const batchSize = session.captureLayoutVersion != null ? 1 : Math.max(rows.length, 1);
  for (let start = 0; start < rows.length; start += batchSize) {
    const batch = rows.slice(start, start + batchSize);
    const telemetry = new Map<number, TelemetryPacket[]>();
    const frameIds = batch.filter((row) => lapHasFrames(session, row)).map((row) => row.id);
    if (frameIds.length > 0) {
      try {
        for (const lap of await getLapsByIds(frameIds, { cacheTelemetry: false })) telemetry.set(lap.id, lap.telemetry);
      } catch (error) {
        console.warn(`[LapConditionsBackfill] Session ${session.id} frame read failed:`, error);
      }
    }
    for (const row of batch) {
      const lap = { ...row, packets: telemetry.get(row.id) ?? [] };
      yield { ...lap, cycle: lapCycle(lap) };
    }
  }
}

function hasCurrentConditions(session: SessionRow, row: LapRow): boolean {
  return row.conditionLapId != null && row.conditionVersion === lapConditionsVersion(session.gameId);
}

function lapConditionsOf(session: SessionRow, record: SessionLap, damaged = false): LapConditionsWrite {
  return buildLapConditions({
    lapId: record.id,
    sessionId: session.id,
    lapSeconds: record.lapTime,
    valid: record.isValid,
    classification: record.classification,
    recordedAt: isoTimestamp(record.createdAt),
    identity: { gameId: session.gameId, carId: session.carId, trackId: session.trackId, pi: record.pi },
    sample: record.packets.length ? sampleLapConditions(record.packets) : null,
    derivationVersion: lapConditionsVersion(session.gameId),
    damaged,
  });
}

/** Finds the pit stops between consecutive laps of one session. */
class PitStopFinder {
  private readonly session: SessionRow;
  private readonly summaries: LapSummary[] = [];
  private readonly stopOutLapIndexes = new Set<number>();
  private readonly drafts: PitStopDraft[] = [];
  private previous: SessionLap | null = null;

  constructor(session: SessionRow) {
    this.session = session;
  }

  accept(record: SessionLap): void {
    const { summaries, previous } = this;
    const index = summaries.length;
    summaries.push({ lapTime: record.lapTime, isValid: record.isValid, classification: record.classification, cycle: record.cycle });
    if (previous?.packets.length && record.packets.length && detectPitVisit(previous, record)) {
      this.stopOutLapIndexes.add(index);
      const draft = draftPitStop(this.session, previous, record, cleanStintLapSeconds(summaries, index - 1, this.stopOutLapIndexes));
      if (draft) this.drafts.push(draft);
    }
    this.previous = record;
  }

  /** The pace model needs the conditions of this session, so they are saved before; `tx` when they are not committed yet. */
  async measure(rows: readonly LapRow[], tx?: Transaction): Promise<{ measured: number; missing: PitStopMeasurementWrite[] }> {
    clearPaceEvidenceCache();
    if (this.drafts.length === 0) return { measured: 0, missing: [] };
    const { gameId, carId, trackId } = this.session;
    const existingStops = new Set(rows.filter((row) => Boolean(row.hasMeasurement)).map((row) => row.lapNumber));
    const key = { gameId, carId, trackId, pi: rows[0]?.pi ?? null };
    const evidence = await (tx ? getUncommittedPaceCells(key, tx) : getPaceEvidence(key)).catch(() => null);
    const paceLap = (query: PaceLapQuery) => evidence ? paceModelLapSeconds(evidence, query) : null;
    let measured = 0;
    const missing: PitStopMeasurementWrite[] = [];
    for (const { write, measurement, paceQuery } of this.drafts) {
      const stop = measurePitStop({ ...measurement, paceModelLapSeconds: paceQuery ? paceLap(paceQuery) : null });
      if (!stop) continue;
      measured++;
      if (!existingStops.has(write.lap)) missing.push({ ...write, measured: stop });
    }
    return { measured, missing };
  }
}

interface SessionConditionRows {
  session: SessionRow;
  rows: LapRow[];
}

/** Works out the conditions and pit stops of one session from laps that another reader decoded. */
export class SessionLapConditions {
  /** Conditions of the laps whose stored row is missing or was made by an older version. */
  private readonly conditions: LapConditionsWrite[] = [];
  private readonly source: SessionConditionRows;
  private readonly repaired: boolean;
  private readonly finder: PitStopFinder;
  private readonly waiting = new Map<number, TelemetryPacket[]>();
  private next = 0;

  private constructor(source: SessionConditionRows, repaired: boolean) {
    this.source = source;
    this.repaired = repaired;
    this.finder = new PitStopFinder(source.session);
  }

  /** Rows saved while the recording was `repaired` from damage may miss or hold wrong values, so all are made again. */
  static async load(sessionId: number, repaired: boolean): Promise<SessionLapConditions | null> {
    const source = await loadSessionConditionRows(sessionId);
    return source && new SessionLapConditions(source, repaired);
  }

  /** A lap recorded before a lap with a lower number waits for it. */
  accept(lapId: number, packets: TelemetryPacket[]): void {
    this.waiting.set(lapId, packets);
    const { rows } = this.source;
    while (this.next < rows.length && (rows[this.next]!.rawByteOffset === null || this.waiting.has(rows[this.next]!.id))) this.process(rows[this.next]!);
  }

  /** Saves the conditions, then the pit stops that have no stored measurement yet. */
  async write(tx: Transaction): Promise<void> {
    const { rows } = this.source;
    while (this.next < rows.length) this.process(rows[this.next]!);
    for (const condition of this.conditions) await writeLapConditions(tx, condition);
    for (const stop of (await this.finder.measure(rows, tx)).missing) await writePitStopMeasurement(tx, stop);
  }

  private process(row: LapRow): void {
    const packets = this.waiting.get(row.id) ?? [];
    this.waiting.delete(row.id);
    this.next++;
    const lap = { ...row, packets };
    const record = { ...lap, cycle: lapCycle(lap) };
    this.finder.accept(record);
    if (hasCurrentConditions(this.source.session, row) && !(this.repaired && packets.length > 0)) return;
    const damaged = packets.length > 0 && lapDamage(packets, this.source.session.gameId).anyDamage;
    this.conditions.push(lapConditionsOf(this.source.session, record, damaged));
  }
}

async function loadSessionConditionRows(sessionId: number): Promise<SessionConditionRows | null> {
  const session = await readDb.select({
    id: sessions.id,
    gameId: sessions.gameId,
    carId: sessions.carId,
    trackId: sessions.trackId,
    rawFile: sessions.rawFile,
    source: sessions.source,
    captureManifestFile: sessions.captureManifestFile,
    captureArchiveFile: sessions.captureArchiveFile,
    captureLayoutVersion: sessions.captureLayoutVersion,
  }).from(sessions).where(eq(sessions.id, sessionId)).get() as SessionRow | undefined;
  if (!session) return null;
  const rows = await readDb.select({
    id: laps.id,
    lapNumber: laps.lapNumber,
    lapTime: laps.lapTime,
    isValid: laps.isValid,
    classification: laps.classification,
    createdAt: laps.createdAt,
    pi: laps.pi,
    rawByteOffset: laps.rawByteOffset,
    rawFrameCount: laps.rawFrameCount,
    captureChunkId: laps.captureChunkId,
    conditionLapId: lapConditions.lapId,
    conditionVersion: lapConditions.derivationVersion,
    hasMeasurement: sql<number>`EXISTS (SELECT 1 FROM pit_stop_measurements p WHERE p.session_id = ${laps.sessionId} AND p.lap = ${laps.lapNumber})`,
  }).from(laps).leftJoin(lapConditions, eq(lapConditions.lapId, laps.id))
    .where(eq(laps.sessionId, sessionId)).orderBy(asc(laps.lapNumber), asc(laps.id)).all() as LapRow[];
  return { session, rows };
}

async function processSession(
  sessionId: number,
  counts: LapConditionsBackfillCounts,
  shouldStop: () => boolean,
): Promise<void> {
  const source = await loadSessionConditionRows(sessionId);
  if (!source) return;
  const { session, rows } = source;
  if (rows.every((row) => hasCurrentConditions(session, row))) return;
  counts.scanned++;
  const finder = new PitStopFinder(session);
  for await (const record of readSessionLaps(session, rows)) {
    finder.accept(record);
    if (hasCurrentConditions(session, record)) continue;
    if (shouldStop()) return;
    const write = lapConditionsOf(session, record);
    await saveLapConditions(write);
    if (write.status === "unavailable") counts.unavailable++;
    else counts.written++;
  }
  const { measured, missing } = await finder.measure(rows);
  for (const stop of missing) {
    if (shouldStop()) return;
    await savePitStopMeasurement(stop);
    counts.pitStops++;
  }
  if (measured > 0) clearPaceEvidenceCache();
}

export async function backfillLapConditions(
  onSession?: (sessionId: number, counts: LapConditionsBackfillCounts) => void,
  shouldStop: () => boolean = () => false,
  excludedGames: readonly GameId[] = [],
): Promise<LapConditionsBackfillCounts> {
  const counts: LapConditionsBackfillCounts = { scanned: 0, written: 0, unavailable: 0, pitStops: 0, failed: 0 };
  if (shouldStop()) return counts;
  const candidates = await candidateSessionIds(excludedGames);
  for (const { id } of candidates) {
    if (shouldStop()) break;
    try {
      await processSession(id, counts, shouldStop);
      onSession?.(id, counts);
    } catch (error) {
      counts.failed++;
      console.warn(`[LapConditionsBackfill] Session ${id}:`, error);
    }
    await Bun.sleep(0);
  }
  return counts;
}
