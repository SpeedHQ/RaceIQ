import { and, asc, desc, eq, exists, inArray, isNull, notExists, sql } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import type { FourWheels } from "@raceiq/shared/racing/live/strategy";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { readDb } from "@raceiq/db";
import { lapConditions, laps, liveCaptures, sessions } from "@raceiq/db/schema";
import { getLapsByIds } from "@raceiq/backend-core/db/lap-read-queries";
import { classifyPitCycleLap, forzaPitTransitionEvidence } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { fuelRefillThreshold } from "./lap-metrics";
import {
  ACTIVE_CAPTURE_STATUSES,
  buildLapConditions,
  isoTimestamp,
  LAP_CONDITIONS_DERIVATION_VERSION,
  sampleLapConditions,
  saveLapConditions,
  savePitStopMeasurement,
  type PitStopMeasurementWrite,
} from "./lap-conditions-queries";
import { measurePitStop } from "./pit-stop-measurement";
import { clearPaceEvidenceCache, getPaceEvidence, paceModelLapSeconds, type PaceLapQuery } from "./pace-evidence";
import { strategyBoundary, StrategyBoundary, strategyContext, strategyPitState } from "./strategy-context";

export interface LapConditionsBackfillCounts {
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

function candidateSessionIds() {
  return readDb.select({ id: sessions.id }).from(sessions).where(and(
    exists(readDb.select({ value: sql`1` }).from(laps).where(eq(laps.sessionId, sessions.id))),
    exists(readDb.select({ value: sql`1` }).from(laps).leftJoin(lapConditions, and(
      eq(lapConditions.lapId, laps.id),
      eq(lapConditions.derivationVersion, LAP_CONDITIONS_DERIVATION_VERSION),
    )).where(and(eq(laps.sessionId, sessions.id), isNull(lapConditions.lapId)))),
    notExists(readDb.select({ value: sql`1` }).from(liveCaptures).where(and(
      eq(liveCaptures.sessionId, sessions.id),
      inArray(liveCaptures.status, [...ACTIVE_CAPTURE_STATUSES]),
    ))),
  )).orderBy(desc(sessions.createdAt), desc(sessions.id)).all();
}

function lapCycle(lap: SessionLap): "in" | "out" | "pit" | null {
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
  const inCycle = lapCycle(inLap);
  const outCycle = lapCycle(outLap);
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

function wearValue(packet: TelemetryPacket, wheel: number): number | null {
  const channel = (["TireWearFL", "TireWearFR", "TireWearRL", "TireWearRR"] as const)[wheel]!;
  const value = positiveFinite(packet[channel]);
  return value != null && value <= 1 ? value : null;
}

export function tyresChanged(before: TelemetryPacket, after: TelemetryPacket, beforeCompounds: FourWheels<string | null>, afterCompounds: FourWheels<string | null>): FourWheels<boolean | null> {
  return [0, 1, 2, 3].map((wheel) => {
    const beforeWear = wearValue(before, wheel);
    const afterWear = wearValue(after, wheel);
    const compoundChanged = beforeCompounds[wheel] != null && afterCompounds[wheel] != null && beforeCompounds[wheel] !== afterCompounds[wheel];
    if (compoundChanged) return true;
    if (beforeWear != null && afterWear != null) {
      if (beforeWear - afterWear >= 0.005) return true;
      if (beforeWear >= 0.005) return false;
    }
    return null;
  }) as FourWheels<boolean | null>;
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

export function cleanStintLapSeconds(records: SessionLap[], stopIndex: number, stopOutLapIndexes: Set<number>): number[] {
  const result: number[] = [];
  for (let index = stopIndex - 1; index >= 0; index--) {
    if (stopOutLapIndexes.has(index)) break;
    const lap = records[index]!;
    const cycle = lapCycle(lap);
    if (cycle === "out") break;
    if (cycle === "in" || cycle === "pit") continue;
    if (lap.classification === "grid_start" || lap.classification === "caution" || lap.classification === "reset") continue;
    if (lap.isValid && lap.lapTime > 0) result.push(lap.lapTime);
  }
  return result;
}

export function paceModelForInLap(packets: readonly TelemetryPacket[], paceLap: (query: PaceLapQuery) => number | null): number | null {
  const sample = sampleLapConditions(packets);
  if (!sample) return null;
  const wear = sample.wearStart.filter((value): value is number => value != null);
  return paceLap({
    compound: sample.compounds.find((compound) => compound != null) ?? null,
    wetness: sample.wetness,
    wear: wear.length ? Math.max(...wear) : null,
    fuel: sample.fuelStart,
  });
}

function deriveStopWrite(
  session: SessionRow,
  records: SessionLap[],
  stopIndex: number,
  stopOutLapIndexes: Set<number>,
  paceLap: (query: PaceLapQuery) => number | null,
): PitStopMeasurementWrite | null {
  const inLap = records[stopIndex]!;
  const outLap = records[stopIndex + 1]!;
  const entries = [
    ...inLap.packets.map((packet) => ({ packet, lap: "in-lap" as const })),
    ...outLap.packets.map((packet) => ({ packet, lap: "out-lap" as const })),
  ];
  if (entries.length === 0) return null;
  const hasPitSignal = entries.some(({ packet }) => strategyPitState(packet) != null);
  const pitEntries = entries.filter(({ packet }) => strategyPitState(packet) === true);
  const before = pitEntries[0]?.packet ?? inLap.packets.at(-1)!;
  const after = (pitEntries.length > 1 ? pitEntries.at(-1)?.packet : outLap.packets[0]) ?? before;
  if (!before || !after) return null;
  const beforeContext = strategyContext(before);
  const afterContext = strategyContext(after);
  const fuelBefore = positiveFinite(before.Fuel);
  const fuelAfter = positiveFinite(after.Fuel);
  const fuelAdded = fuelBefore != null && fuelAfter != null && fuelAfter - fuelBefore >= fuelRefillThreshold(afterContext.fuelUnit)
    ? fuelAfter - fuelBefore : null;
  const energyBefore = positiveFinite(before.lmu?.virtualEnergy);
  const energyAfter = positiveFinite(after.lmu?.virtualEnergy);
  const energyAdded = energyBefore != null && energyAfter != null && energyAfter - energyBefore >= 0.005
    ? energyAfter - energyBefore : null;
  const changedTyres = tyresChanged(before, after, beforeContext.compounds, afterContext.compounds);
  const hasService = fuelAdded != null || energyAdded != null || changedTyres.some((value) => value === true);
  if (!hasService) return null;
  const inStationary = stationaryInLap(inLap.packets, "in-lap", inLap.lapTime, hasPitSignal);
  const outStationary = stationaryInLap(outLap.packets, "out-lap", outLap.lapTime, hasPitSignal);
  const stationarySeconds = inStationary.seconds + outStationary.seconds;
  const stationaryIn = inStationary.seconds >= outStationary.seconds
    ? (inStationary.label ?? "in-lap") : (outStationary.label ?? "out-lap");
  const measured = measurePitStop({
    inLapSeconds: inLap.lapTime,
    outLapSeconds: outLap.lapTime,
    cleanStintLapSeconds: cleanStintLapSeconds(records, stopIndex, stopOutLapIndexes),
    paceModelLapSeconds: paceModelForInLap(inLap.packets, paceLap),
    stationarySeconds,
    stationaryIn,
  });
  if (!measured) return null;
  return {
    sessionId: session.id,
    lap: inLap.lapNumber,
    gameId: session.gameId,
    carId: session.carId,
    trackId: session.trackId,
    pi: afterContext.pi ?? inLap.pi ?? null,
    measured,
    fuelAdded,
    tyresChanged: changedTyres,
    energyAdded,
    recordedAt: isoTimestamp(outLap.createdAt),
  };
}

function deriveStopWrites(session: SessionRow, records: SessionLap[], paceLap: (query: PaceLapQuery) => number | null): PitStopMeasurementWrite[] {
  const writes: PitStopMeasurementWrite[] = [];
  const stopOutLapIndexes = new Set<number>();
  for (let index = 0; index < records.length - 1; index++) {
    const inLap = records[index]!;
    const outLap = records[index + 1]!;
    if (inLap.packets.length === 0 || outLap.packets.length === 0) continue;
    if (!detectPitVisit(inLap, outLap)) continue;
    stopOutLapIndexes.add(index + 1);
    const write = deriveStopWrite(session, records, index, stopOutLapIndexes, paceLap);
    if (write) writes.push(write);
  }
  return writes;
}

async function processSession(
  sessionId: number,
  counts: LapConditionsBackfillCounts,
  shouldStop: () => boolean,
): Promise<void> {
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
  if (!session) return;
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
  const pending = rows.filter((row) => row.conditionLapId == null || row.conditionVersion !== LAP_CONDITIONS_DERIVATION_VERSION);
  if (pending.length === 0) return;
  counts.scanned++;
  const frameIds = rows.filter((row) => lapHasFrames(session, row)).map((row) => row.id);
  const telemetry = new Map<number, TelemetryPacket[]>();
  if (frameIds.length > 0) {
    try {
      const decoded = await getLapsByIds(frameIds);
      for (const lap of decoded) telemetry.set(lap.id, lap.telemetry);
    } catch (error) {
      console.warn(`[LapConditionsBackfill] Session ${sessionId} frame read failed:`, error);
    }
  }
  const records: SessionLap[] = rows.map((row) => ({ ...row, packets: telemetry.get(row.id) ?? [] }));
  for (const record of records) {
    if (record.conditionLapId != null && record.conditionVersion === LAP_CONDITIONS_DERIVATION_VERSION) continue;
    if (shouldStop()) return;
    const sample = record.packets.length ? sampleLapConditions(record.packets) : null;
    const write = buildLapConditions({
      lapId: record.id,
      sessionId: session.id,
      lapSeconds: record.lapTime,
      valid: record.isValid,
      classification: record.classification,
      recordedAt: isoTimestamp(record.createdAt),
      identity: { gameId: session.gameId, carId: session.carId, trackId: session.trackId, pi: record.pi },
      sample,
      derivationVersion: LAP_CONDITIONS_DERIVATION_VERSION,
    });
    await saveLapConditions(write);
    if (write.status === "unavailable") counts.unavailable++;
    else counts.written++;
  }
  clearPaceEvidenceCache();
  const existingStops = new Set(rows.filter((row) => Boolean(row.hasMeasurement)).map((row) => row.lapNumber));
  const evidence = await getPaceEvidence({ gameId: session.gameId, carId: session.carId, trackId: session.trackId, pi: records[0]?.pi ?? null })
    .catch(() => null);
  const paceLap = (query: PaceLapQuery) => evidence ? paceModelLapSeconds(evidence, query) : null;
  const stopWrites = deriveStopWrites(session, records, paceLap);
  for (const write of stopWrites) {
    if (existingStops.has(write.lap)) continue;
    if (shouldStop()) return;
    await savePitStopMeasurement(write);
    counts.pitStops++;
  }
  if (stopWrites.length > 0) clearPaceEvidenceCache();
}

export async function backfillLapConditions(
  onSession?: (sessionId: number, counts: LapConditionsBackfillCounts) => void,
  shouldStop: () => boolean = () => false,
): Promise<LapConditionsBackfillCounts> {
  const counts: LapConditionsBackfillCounts = { scanned: 0, written: 0, unavailable: 0, pitStops: 0, failed: 0 };
  if (shouldStop()) return counts;
  const candidates = await candidateSessionIds();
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
