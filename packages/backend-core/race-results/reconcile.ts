import type { GameId } from "@raceiq/shared/games/ids";
import { getLapById } from "../db/lap-read-queries";
import { getLapsForSession } from "../db/lap-reprocessing-queries";
import { and, eq, gt } from "drizzle-orm";
import { readDb as db } from "@raceiq/db";
import { sessions } from "@raceiq/db/schema";
import { updateSession } from "../db/session-queries";
import { getSessionResult, upsertSessionResult, type StoredSessionResult } from "@raceiq/db/session-result-queries";
import { getSessionRawFile, iterateSessionTelemetry } from "../db/telemetry-replay-storage";
import { deriveRaceResult, normalizeSessionType } from "./derive";
import { RaceSourceAccumulator } from "./source";
import type { DerivedRaceResult, PitEvent, RaceSourceObservation } from "./types";
import type { RaceResultRawInputIdentity } from "@raceiq/shared/racing/results/types";
import { hashRawCapture, rawCaptureObjectId } from "../session-capture/identity";

import { RACE_RESULT_PROCESSOR_ID } from "./processor";

async function rawInputIdentity(sessionId: number, rawFile: string | null | undefined): Promise<RaceResultRawInputIdentity | null> {
  if (!rawFile) return null;
  try {
    const contentHash = await hashRawCapture(rawFile);
    return contentHash ? { objectId: rawCaptureObjectId(sessionId), contentHash } : null;
  } catch {
    return null;
  }
}

function toStoredPitEvent(event: PitEvent) {
  return {
    sequence: event.sequence,
    eventType: event.eventType ?? "pit",
    lapNumber: event.lapNumber,
    elapsedSeconds: event.elapsedSeconds,
    durationSeconds: event.durationSeconds,
    service: event.service,
    tyreChange: event.tyreChange,
    fuelAdded: event.fuelAdded,
    fuelBefore: event.fuelBefore,
    fuelAfter: event.fuelAfter,
    positionBefore: event.positionBefore ?? null,
    positionAfter: event.positionAfter ?? null,
    linkage: event.linkage,
    source: event.source,
  };
}

export interface ReconcileSessionReport {
  sessionId: number;
  status: "enriched" | "unchanged" | "skipped" | "ambiguous" | "error";
  eventCount: number;
  reasons: string[];
}

export interface BackfillReport {
  processed: number;
  enriched: number;
  unchanged: number;
  skipped: number;
  ambiguous: number;
  errors: number;
  results: ReconcileSessionReport[];
}

export async function reconcileSessionResult(sessionId: number, gameId: GameId): Promise<ReconcileSessionReport> {
  const readReasons: string[] = [];
  let accumulator = new RaceSourceAccumulator(gameId);
  let packetCount = 0;
  try {
    for await (const packet of iterateSessionTelemetry(sessionId, gameId)) {
      accumulator.add(packet);
      packetCount++;
    }
  } catch {
    readReasons.push("session-raw-parse-error");
    accumulator = new RaceSourceAccumulator(gameId);
    packetCount = 0;
  }
  return publishSessionResult(sessionId, gameId, accumulator, packetCount, readReasons);
}

/** Derive and store the race result from packets the caller already read into `accumulator`. */
export async function publishSessionResult(
  sessionId: number,
  gameId: GameId,
  accumulator: RaceSourceAccumulator,
  packetCount: number,
  readReasons: string[] = [],
): Promise<ReconcileSessionReport> {
  const session = await db
    .select({ sessionType: sessions.sessionType })
    .from(sessions)
    .where(and(eq(sessions.id, sessionId), eq(sessions.gameId, gameId)))
    .get();
  if (!session) return { sessionId, status: "skipped", eventCount: 0, reasons: ["session-not-found"] };

  if (packetCount === 0) await addLapTelemetry(sessionId, accumulator, readReasons);
  const source = accumulator.finish();
  await reconcileSessionType(sessionId, gameId, session.sessionType, source);
  const derived = deriveRaceResult({ ...source, reasons: [...source.reasons, ...readReasons] });
  derived.provenance = {
    ...derived.provenance,
    rawInput: await rawInputIdentity(sessionId, await getSessionRawFile(sessionId, gameId)),
  };
  const unchanged = isStoredResultCurrent(await getSessionResult(sessionId, gameId), derived);
  await upsertSessionResult({
    sessionId,
    processorVersion: RACE_RESULT_PROCESSOR_ID,
    sessionType: derived.sessionType,
    classification: derived.classification,
    outcomeStatus: derived.outcomeStatus,
    finishingPosition: derived.finishingPosition,
    qualifyingPosition: derived.qualifyingPosition,
    isPodium: derived.isPodium,
    isFastestLap: derived.isFastestLap,
    pitCount: derived.pitCount,
    tyreStrategy: derived.tyreStrategy,
    fuelStrategy: derived.fuelStrategy,
    provenance: derived.provenance,
    evidence: derived.evidence,
    reasons: derived.reasons,
  }, derived.events.map(toStoredPitEvent));

  const status = unchanged ? "unchanged" : derived.outcomeStatus === "confirmed" ? "enriched" : "ambiguous";
  return { sessionId, status, eventCount: derived.events.length, reasons: derived.reasons };
}

async function addLapTelemetry(sessionId: number, accumulator: RaceSourceAccumulator, readReasons: string[]): Promise<void> {
  for (const { id } of await getLapsForSession(sessionId)) {
    const lap = await getLapById(id);
    if (!lap) {
      readReasons.push(`lap-${id}-missing`);
      continue;
    }
    if (lap.parseError) readReasons.push(`lap-${id}-parse-error`);
    for (const packet of lap.telemetry) accumulator.add(packet);
  }
}

async function reconcileSessionType(sessionId: number, gameId: GameId, storedType: string | null, source: RaceSourceObservation): Promise<void> {
  const sessionTypeConflict = source.evidence.conflicts.some((conflict) => conflict.startsWith("session-type:"));
  const hasDirectTypeEvidence = source.evidence.fieldStatus.sessionType === "direct" && !!source.sessionType;
  if (gameId === "f1-2025" && hasDirectTypeEvidence && !sessionTypeConflict) {
    if (source.sessionType !== storedType) await updateSession(sessionId, { sessionType: source.sessionType! });
    return;
  }
  if (!storedType) return;
  if (!source.sessionType) {
    source.sessionType = storedType;
    source.evidence.fieldStatus.sessionType = "direct";
    const fields = source.provenance.fields as Record<string, unknown> | undefined;
    if (fields) fields.sessionType = "sessions.session_type";
  } else if (normalizeSessionType(storedType) !== normalizeSessionType(source.sessionType)) {
    source.evidence.conflicts.push(`session-type:session-row=${storedType}|telemetry=${source.sessionType}`);
  }
}

function isStoredResultCurrent(existing: StoredSessionResult | null, derived: DerivedRaceResult): boolean {
  return existing != null &&
    existing.processorVersion === RACE_RESULT_PROCESSOR_ID &&
    existing.sessionType === derived.sessionType &&
    existing.classification === derived.classification &&
    existing.outcomeStatus === derived.outcomeStatus &&
    existing.finishingPosition === derived.finishingPosition &&
    existing.qualifyingPosition === derived.qualifyingPosition &&
    existing.isPodium === derived.isPodium &&
    existing.isFastestLap === derived.isFastestLap &&
    existing.pitCount === derived.pitCount &&
    JSON.stringify(existing.tyreStrategy) === JSON.stringify(derived.tyreStrategy) &&
    JSON.stringify(existing.fuelStrategy) === JSON.stringify(derived.fuelStrategy) &&
    JSON.stringify(existing.provenance) === JSON.stringify(derived.provenance) &&
    JSON.stringify(existing.evidence) === JSON.stringify(derived.evidence) &&
    JSON.stringify(existing.reasons) === JSON.stringify(derived.reasons) &&
    existing.events.length === derived.events.length &&
    existing.events.every((event, index) => {
      const expected = derived.events[index];
      return expected != null &&
        event.sequence === expected.sequence &&
        event.eventType === (expected.eventType ?? "pit") &&
        event.positionBefore === (expected.positionBefore ?? null) &&
        event.positionAfter === (expected.positionAfter ?? null) &&
        event.lapNumber === expected.lapNumber &&
        event.elapsedSeconds === expected.elapsedSeconds &&
        event.durationSeconds === expected.durationSeconds &&
        event.service === expected.service &&
        event.fuelAdded === expected.fuelAdded &&
        event.fuelBefore === expected.fuelBefore &&
        event.fuelAfter === expected.fuelAfter &&
        event.linkage === expected.linkage &&
        JSON.stringify(event.tyreChange) === JSON.stringify(expected.tyreChange) &&
        JSON.stringify(event.source) === JSON.stringify(expected.source);
    });
}

const reconciliationInFlight = new Map<number, Promise<ReconcileSessionReport>>();

export function reconcileSessionResultAfterLap(sessionId: number, gameId: GameId): Promise<ReconcileSessionReport> {
  const existing = reconciliationInFlight.get(sessionId);
  if (existing) return existing;
  const pending = reconcileSessionResult(sessionId, gameId).finally(() => reconciliationInFlight.delete(sessionId));
  reconciliationInFlight.set(sessionId, pending);
  return pending;
}

export async function backfillRaceResults(options: {
  gameId: GameId;
  limit: number;
  afterSessionId?: number;
}): Promise<BackfillReport> {
  const limit = Math.max(1, Math.min(100, Math.trunc(options.limit)));
  // Select metadata only: listing sessions also scans recordings for duration.
  const candidates = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(and(
      eq(sessions.gameId, options.gameId),
      options.afterSessionId == null ? undefined : gt(sessions.id, options.afterSessionId),
    ))
    .orderBy(sessions.id)
    .all();
  const selectedSessions = candidates
    .slice(0, limit);
  const results: ReconcileSessionReport[] = [];
  for (const session of selectedSessions) {
    try {
      results.push(await reconcileSessionResult(session.id, options.gameId));
    } catch (error) {
      results.push({ sessionId: session.id, status: "error", eventCount: 0, reasons: [error instanceof Error ? error.message : "unknown-error"] });
    }
  }
  const counts: Record<ReconcileSessionReport["status"], number> = { enriched: 0, unchanged: 0, skipped: 0, ambiguous: 0, error: 0 };
  for (const result of results) counts[result.status]++;
  return { processed: results.length, enriched: counts.enriched, unchanged: counts.unchanged, skipped: counts.skipped, ambiguous: counts.ambiguous, errors: counts.error, results };
}

