/**
 * Session reprocessing: replay raw .bin frames through the current lap detector
 * to update lap boundaries after a lap detection algorithm change.
 */
import { logger } from "../runtime/logger";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter, currentTelemetryVersionIdentity } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { iterateImportedPackets, loadSessionSource } from "./source-loader";
import { RaceSourceAccumulator } from "../race-results/source";
import { publishSessionResult } from "../race-results/reconcile";
import { packetIndexToLegacyMotecOffset } from "../motec/source-archive";
import { getLapsForSession, updateLapRawIndex, replaceLapsForSession } from "../db/lap-reprocessing-queries";
import { laps, liveCaptures, sessions } from "@raceiq/db/schema";
import { eq } from "drizzle-orm";
import { client, db, readDb } from "@raceiq/db";
import { executeTransactionStatement } from "@raceiq/db/transaction-statements";
import { enqueueSessionCaptureSplit, updateSessionRawFile } from "../db/session-queries";
import { withSessionCaptureMaintenanceLock } from "./maintenance-lock";
import { invalidateClassificationMigrationSource } from "./classification-migration";
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { raceStrategyRuntime } from "../telemetry/race-strategy-ports";
import type { LapDetectorCallbacks } from "@raceiq/game-sdk/lap-detection/types";
import { cacheDelete } from "../db/telemetry-replay-storage";
import type { StrategyHistoryUpdatedMessage } from "@raceiq/shared/racing/live/strategy";
import { detectCaptureLaps } from "./capture-lap-detection";
export interface ReprocessResult {
  sessionId: number;
  lapsDetected: number;
  lapsUpdated: number;
  strategy: "in-place" | "replace";
}

export class SessionRawFileMissingError extends Error {
  constructor(sessionId: number, rawFile?: string) {
    super(
      rawFile
        ? `Session ${sessionId} raw file not found: ${rawFile}`
        : `Session ${sessionId} has no raw file to reprocess`,
    );
    this.name = "SessionRawFileMissingError";
  }
}

export class SessionNotFoundError extends Error {
  constructor(sessionId: number) {
    super(`Session ${sessionId} not found`);
    this.name = "SessionNotFoundError";
  }
}

/**
 * Replay a session's raw .bin file through the current lap detector.
 * Updates lap frame indexes and metadata in the DB.
 */
export async function reprocessSession(sessionId: number): Promise<ReprocessResult> {
  const result = await withSessionCaptureMaintenanceLock(() => reprocessSessionUnlocked(sessionId));
  const row = await readDb.select({ rawFile: sessions.rawFile }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row?.rawFile?.toLowerCase().endsWith(".ibt")) await enqueueSessionCaptureSplit(sessionId);
  return result;
}

/** Reconstruct missing strategy evidence without updating or redetecting stored laps. */
export async function backfillSessionStrategy(sessionId: number): Promise<ReprocessResult | null> {
  return withSessionCaptureMaintenanceLock(async () => {
    if (!await raceStrategyRuntime().needsBackfill(sessionId)) return null;
    return reprocessSessionUnlocked(sessionId, true);
  });
}

async function reprocessSessionUnlocked(sessionId: number, strategyOnly = false): Promise<ReprocessResult> {
  const sessionRows = await readDb.select({ rawFile: sessions.rawFile, source: sessions.source, gameId: sessions.gameId, carId: sessions.carId, trackId: sessions.trackId, ownership: sessions.ownership, createdAt: sessions.createdAt, lapDetectorVersion: sessions.lapDetectorVersion, captureFormatVersion: sessions.captureFormatVersion })
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .all();
  const liveCapture = await readDb.select({ status: liveCaptures.status }).from(liveCaptures)
    .where(eq(liveCaptures.sessionId, sessionId)).get();
  if (liveCapture && ["recording", "finalizing", "recovering"].includes(liveCapture.status)) {
    throw new Error(`Session ${sessionId} live capture is ${liveCapture.status}; reprocess after capture recovery/seal`);
  }
  const session = sessionRows[0];
  if (!session) {
    throw new SessionNotFoundError(sessionId);
  }
  if (!session.rawFile) {
    throw new SessionRawFileMissingError(sessionId);
  }
  if (!(await Bun.file(session.rawFile).exists())) {
    throw new SessionRawFileMissingError(sessionId, session.rawFile);
  }

  const gameId = session.gameId as GameId;
  const serverGame = getServerGame(gameId);
  const versionIdentity = currentTelemetryVersionIdentity(gameId);

  const source = {
    rawFile: session.rawFile, source: session.source, gameId,
    carId: session.carId, trackId: session.trackId, captureFormatVersion: session.captureFormatVersion,
  };
  const ibt = session.rawFile.toLowerCase().endsWith(".ibt");
  const loaded = session.rawFile.endsWith(".motec.zip") ? await loadSessionSource(source) : null;
  const existingLaps = await getLapsForSession(sessionId);
  const capturingDb = new CapturingDbAdapter();
  const createdAt = new Date(/[zZ]|[+-]\d\d:\d\d$/.test(session.createdAt) ? session.createdAt : `${session.createdAt}Z`).toISOString();
  const strategyRebuild = raceStrategyRuntime().createRebuild(sessionId, session.ownership === "mine" ? "local-player" : `unidentified-source:${sessionId}`, createdAt);
  const callbacks: LapDetectorCallbacks = {
    onLapComplete: (event) => strategyRebuild.prepare(event),
    onLapSaved: (event) => strategyRebuild.saved(event, capturingDb.getCapturedLap(event.lapId)),
  };
  const accumulator = new RaceSourceAccumulator(gameId);
  let packetCount = 0;
  const frameOrdinals = new Map<number, number>();
  let packetIdentity: { carId: string; trackId: string } | null = null;
  const observePacket = (packet: TelemetryPacket): void => {
    accumulator.add(packet);
    packetCount++;
    if (!packetIdentity && packet.carId && packet.trackId) packetIdentity = { carId: String(packet.carId), trackId: String(packet.trackId) };
  };
  let detectorId: string;
  if (ibt) {
    const detector = serverGame.createLapDetector({ db: capturingDb, bypassPacketRateFilter: true, callbacks, logger });
    let index = 0;
    for await (const packet of iterateImportedPackets(source)) {
      strategyRebuild.ensure(packet);
      observePacket(packet);
      await detector.feed(packet, index++);
      strategyRebuild.observe(packet);
    }
    await detector.flushIncompleteLap?.();
    detectorId = detector.detectorId;
  } else if (loaded?.kind === "packets") {
    const detector = serverGame.createLapDetector({ db: capturingDb, bypassPacketRateFilter: true, callbacks, logger });
    for (let index = 0; index < loaded.packets.length; index++) {
      const offset = loaded.offsetEncoding === "packet-index"
        ? index
        : packetIndexToLegacyMotecOffset(gameId, index);
      frameOrdinals.set(offset, index);
      strategyRebuild.ensure(loaded.packets[index]!);
      observePacket(loaded.packets[index]!);
      await detector.feed(loaded.packets[index]!, offset);
      strategyRebuild.observe(loaded.packets[index]!);
    }
    await detector.flushIncompleteLap?.();
    detectorId = detector.detectorId;
  } else {
    // Canonical captures, including gzip and sparse records, stream one frame
    // at a time; only MoTeC archives require packet materialization.
    // Without a batch callback the replay cannot stop early, so it always returns a result.
    detectorId = (await detectCaptureLaps(source, serverGame, capturingDb, {
      callbacks,
      observer: strategyRebuild,
      replayCompletionTail: true,
      onFrame: (offset, ordinal) => frameOrdinals.set(offset, ordinal),
      onOwnedPacket: observePacket,
    }))!.detectorId;
  }
  const metricsByCapturedLap = new Map(capturingDb.lapMetrics.map(({ lapId, ...metrics }) => [lapId, metrics]));

  const detectedLaps = capturingDb.laps;
  strategyRebuild.finish();
  if (existingLaps.length > 0 && detectedLaps.length === 0) {
    throw new Error(`Session ${sessionId} replay detected no laps; preserving ${existingLaps.length} existing lap(s)`);
  }
  const detectedSession = capturingDb.sessions[0] ?? packetIdentity;
  const identityChanged = Boolean(detectedSession &&
    ((detectedSession.carId && detectedSession.carId !== session.carId) ||
      (detectedSession.trackId && detectedSession.trackId !== session.trackId)));
  const carId = detectedSession?.carId || session.carId;
  const trackId = detectedSession?.trackId || session.trackId;

  if (strategyOnly) {
    if (identityChanged) throw new Error(`Session ${sessionId} recording identity differs; preserving stored laps`);
    const changes = await withDatabaseWrite(async () => {
      const transaction = await client.transaction("write");
      try {
        const bindings = await transaction.execute({ sql: "SELECT id, raw_byte_offset, raw_frame_count, lap_number FROM laps WHERE session_id = ?", args: [sessionId] });
        const changes = await strategyRebuild.activate(transaction,
          { gameId, carId: session.carId, trackId: session.trackId, ownership: session.ownership }, bindings.rows);
        await transaction.commit();
        return changes;
      } catch (error) {
        await transaction.rollback();
        throw error;
      }
    });
    raceStrategyRuntime().publishHistory(changes);
    return { sessionId, lapsDetected: detectedLaps.length, lapsUpdated: 0, strategy: "in-place" };
  }

  let strategy!: "in-place" | "replace";
  let lapsUpdated = 0;

  const frameInterval = (offset: number | null, count: number): [number, number] | null => {
    if (offset == null || count <= 0) return null;
    const start = ibt ? offset : frameOrdinals.get(offset);
    return start == null ? null : [start, start + count];
  };
  const overlaps = (a: [number, number] | null, b: [number, number] | null) =>
    a != null && b != null && a[0] < b[1] && b[0] < a[1];
  const sharedFrames = (a: [number, number], b: [number, number]) =>
    Math.min(a[1], b[1]) - Math.max(a[0], b[0]);

  const inPlaceMatches = detectedLaps.map((detected) => {
    const detectedWindow = frameInterval(detected.rawByteOffset, detected.rawFrameCount);
    if (!detectedWindow) return undefined;
    const candidates = existingLaps
      .map((lap) => ({ lap, window: frameInterval(lap.rawByteOffset, lap.rawFrameCount ?? 0) }))
      .filter((candidate): candidate is { lap: typeof existingLaps[number]; window: [number, number] } =>
        candidate.window != null && overlaps(detectedWindow, candidate.window))
      .sort((a, b) => sharedFrames(detectedWindow, b.window) - sharedFrames(detectedWindow, a.window));
    return candidates[0]?.lap;
  });
  const uniqueInPlaceMatches = new Set(inPlaceMatches.filter(Boolean).map((lap) => lap!.id)).size === inPlaceMatches.length;
  const afterCommit: Array<() => void> = [];
  let historyChanges!: StrategyHistoryUpdatedMessage[];
  await withDatabaseWrite(async () => {
    const transaction = await client.transaction("write");
    try {
  if (detectedLaps.length === existingLaps.length && uniqueInPlaceMatches &&
      inPlaceMatches.every((lap, index) => lap?.lapNumber === detectedLaps[index]!.lapNumber &&
        lap.rawByteOffset === detectedLaps[index]!.rawByteOffset && lap.rawFrameCount === detectedLaps[index]!.rawFrameCount) &&
      !identityChanged && session.lapDetectorVersion !== null) {
    strategy = "in-place";
    for (let index = 0; index < detectedLaps.length; index++) {
      const detected = detectedLaps[index]!;
      const existing = inPlaceMatches[index]!;
      const sectors = detected.sectors ? [...detected.sectors] : null;
      await updateLapRawIndex(
        existing.id,
        detected.rawByteOffset,
        detected.rawFrameCount,
        detected.lapTime,
        detected.isValid,
        detected.invalidReason,
        sectors,
        detected.classification,
        versionIdentity,
        detected.nativeSectors ?? null,
        detected.id === undefined ? undefined : metricsByCapturedLap.get(detected.id),
        transaction,
      );
      lapsUpdated++;
      afterCommit.push(() => cacheDelete(existing.id));
    }
  } else {
    strategy = "replace";
    const available = [...existingLaps];
    const runsByCapturedLap = new Map(capturingDb.timeAttackRuns.map(({ lapId, map, routeId, splitsMs }) => [lapId, { map, routeId, splitsMs }]));
    const replacements = detectedLaps.map((detected) => {
      const detectedWindow = frameInterval(detected.rawByteOffset, detected.rawFrameCount);
      const candidates = detectedWindow == null ? [] : available
        .map((lap) => ({ lap, window: frameInterval(lap.rawByteOffset, lap.rawFrameCount ?? 0) }))
        .filter((candidate): candidate is { lap: typeof existingLaps[number]; window: [number, number] } =>
          candidate.window != null && overlaps(detectedWindow, candidate.window))
        .sort((a, b) => sharedFrames(detectedWindow, b.window) - sharedFrames(detectedWindow, a.window));
      const preserved = candidates.length > 0
        ? available.splice(available.findIndex((lap) => lap.id === candidates[0]!.lap.id), 1)[0]
        : undefined;
      return {
        lapId: preserved?.id ?? null,
        lapNumber: detected.lapNumber,
        lapTime: detected.lapTime,
        isValid: detected.isValid,
        isFavorite: preserved?.isFavorite ?? false,
        rawByteOffset: detected.rawByteOffset,
        rawFrameCount: detected.rawFrameCount,
        tuneId: preserved?.tuneId ?? null,
        notes: preserved?.notes ?? null,
        invalidReason: detected.invalidReason,
        sectors: detected.sectors ? [...detected.sectors] : null,
        nativeSectors: detected.nativeSectors ?? null,
        classification: detected.classification,
        versionIdentity,
        metrics: detected.id === undefined ? undefined : metricsByCapturedLap.get(detected.id),
        timeAttackRun: detected.id === undefined ? null : runsByCapturedLap.get(detected.id) ?? null,
      };
    });
    const unplacedNotes: string[] = [];
    const carriedOntoPreserved = new Set<(typeof replacements)[number]>();
    for (const orphan of available) {
      const hasNotes = Boolean(orphan.notes?.trim());
      if (!hasNotes && !orphan.isFavorite && orphan.tuneId == null) continue;
      const orphanWindow = frameInterval(orphan.rawByteOffset, orphan.rawFrameCount ?? 0);
      const overlapping = orphanWindow == null ? [] : replacements.filter((replacement) => {
        const window = frameInterval(replacement.rawByteOffset, replacement.rawFrameCount);
        return window != null && overlaps(orphanWindow, window);
      });
      if (overlapping.length === 0) {
        if (hasNotes) unplacedNotes.push(`Lap ${orphan.lapNumber}: ${orphan.notes}`);
        continue;
      }
      const target = overlapping.reduce((best, candidate) => {
        const shared = (replacement: typeof candidate) =>
          sharedFrames(orphanWindow!, frameInterval(replacement.rawByteOffset, replacement.rawFrameCount)!);
        return shared(candidate) > shared(best) ? candidate : best;
      });
      if (hasNotes) target.notes = target.notes?.trim() ? `${target.notes}\n\n${orphan.notes}` : orphan.notes;
      if (orphan.isFavorite) target.isFavorite = true;
      if (target.tuneId == null) target.tuneId = orphan.tuneId ?? null;
      if (target.lapId !== null) carriedOntoPreserved.add(target);
    }
    if (unplacedNotes.length > 0) {
      const current = await executeTransactionStatement(transaction, db.select({ notes: sessions.notes }).from(sessions).where(eq(sessions.id, sessionId)));
      const currentNotes = current.rows[0]?.notes == null ? "" : String(current.rows[0].notes);
      const addition = unplacedNotes.join("\n\n");
      await executeTransactionStatement(transaction, db.update(sessions)
        .set({ notes: currentNotes.trim() ? `${currentNotes}\n\n${addition}` : addition })
        .where(eq(sessions.id, sessionId)));
    }
    afterCommit.push(await replaceLapsForSession(sessionId, replacements, identityChanged ? { carId, trackId } : undefined, transaction));
    for (const carried of carriedOntoPreserved) {
      await executeTransactionStatement(transaction, db.update(laps)
        .set({ notes: carried.notes, isFavorite: carried.isFavorite, tuneId: carried.tuneId })
        .where(eq(laps.id, carried.lapId!)));
    }
    lapsUpdated = detectedLaps.length;
  }

  await updateSessionRawFile(sessionId, session.rawFile!, detectorId, versionIdentity, transaction);
  const savedLaps = await transaction.execute({
    sql: "SELECT id, raw_byte_offset, raw_frame_count, lap_number FROM laps WHERE session_id = ?",
    args: [sessionId],
  });
  historyChanges = await strategyRebuild.activate(transaction, { gameId, carId, trackId, ownership: session.ownership }, savedLaps.rows);
  await transaction.commit();
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
  });
  await invalidateClassificationMigrationSource(session.rawFile!);
  for (const publish of afterCommit) publish();
  raceStrategyRuntime().publishHistory(historyChanges);
  await publishSessionResult(sessionId, gameId, accumulator, packetCount);

  return { sessionId, lapsDetected: detectedLaps.length, lapsUpdated, strategy };
}
