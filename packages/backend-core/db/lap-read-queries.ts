import { cacheGet, cacheSet, LapParseError, parseRawLapFrames, parseSessionLapsBatched } from "./telemetry-replay-storage";
import { resolveLapCaptureArtifact } from "../session-capture/source-loader";
import { decodeGameId, mergeLapProcessingMetadata, toLapMeta } from "@raceiq/db/lap-meta";
import { paceLapCondition } from "@raceiq/db/lap-eligibility";
import { eq, desc, and, sql, inArray } from "drizzle-orm";
import { readDb } from "@raceiq/db";
import { sessions, laps, tunes, localAccountOwner, sessionCaptureSplitJobs, timeAttackRuns } from "@raceiq/db/schema";
import { findAcEvoFreeRoamRoute, runSectorTimes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { FreeRoamRunMeta, LapMeta, ProcessingMetadata, SessionCaptureSplitPhase } from "@raceiq/shared/racing/sessions/types";
import { getLiveLapCaptureSnapshot } from "./live-capture-queries";
import { resolveLiveLapCaptureArtifact } from "../session-capture/source-loader";
import { resolve } from "node:path";
import { getLmuOpponentProcessing } from "../session-capture/lmu-opponent-index-runtime";
import { readLmuOpponentRetention } from "../session-capture/lmu-companion";
const inFlightSessionDecodes = new Map<string, Promise<void>>();
const localOriginalOwner = sql`(${sessions.ownerUserId} IS NULL OR ${sessions.ownerUserId} = (SELECT ${localAccountOwner.onlineUserId} FROM ${localAccountOwner} WHERE ${localAccountOwner.id} = 1))`;

const READY_PROCESSING: ProcessingMetadata = { state: "ready", stage: null, error: null };

export async function withLapProcessingMetadata<T extends {
  id: number;
  gameId: string;
  rawFile: string | null;
  captureManifestFile?: string | null;
  capturePhase?: SessionCaptureSplitPhase | null;
}>(
  rows: readonly T[],
  knownProcessingByLapId?: ReadonlyMap<number, ProcessingMetadata>,
): Promise<(T & { processing: ProcessingMetadata })[]> {
  const paths = new Map<string, string>();
  for (const row of rows) {
    if (row.gameId !== "lmu" || knownProcessingByLapId?.has(row.id)) continue;
    const sourcePath = row.captureManifestFile ?? row.rawFile;
    if (sourcePath) paths.set(resolve(sourcePath), sourcePath);
  }
  const indexProcessing = new Map<string, ProcessingMetadata>();
  await Promise.all([...paths].map(async ([key, sourcePath]) => {
    indexProcessing.set(key, await getLmuOpponentProcessing(sourcePath));
  }));
  return rows.map((row) => {
    const known = knownProcessingByLapId?.get(row.id);
    if (known) return { ...row, processing: known };
    const sourcePath = row.gameId === "lmu" ? row.captureManifestFile ?? row.rawFile : null;
    const indexState = sourcePath ? indexProcessing.get(resolve(sourcePath)) : undefined;
    return {
      ...row,
      processing: mergeLapProcessingMetadata(row.capturePhase, indexState ?? READY_PROCESSING),
    };
  });
}

interface LapStats {
  totalLaps: number;
  validLaps: number;
  totalTimeSec: number;
  uniqueCars: number;
  uniqueTracks: number;
  lapsByTrack: { gameId: GameId; trackId: string; count: number }[];
}


export async function getLapStats(gameId?: GameId): Promise<LapStats> {
  const owned = sql`${sessions.ownership} = 'mine' AND ${localOriginalOwner} AND ${laps.driverAttribution} = 'Self'`;
  const whereClause = gameId ? sql`WHERE sessions.game_id = ${gameId} AND ${owned}` : sql`WHERE ${owned}`;
  const carIdentity = sql`sessions.car_id`;
  const trackIdentity = sql`sessions.track_id`;
  const whereClauseByTrack = gameId
    ? sql`WHERE sessions.game_id = ${gameId} AND ${owned} AND laps.lap_time > 0 AND ${trackIdentity} != ''`
    : sql`WHERE ${owned} AND laps.lap_time > 0 AND ${trackIdentity} != ''`;

  const totals = await readDb.all<{
    totalLaps: number;
    validLaps: number;
    totalTimeSec: number;
    uniqueCars: number;
    uniqueTracks: number;
  }>(sql`
    SELECT
      COUNT(*) as totalLaps,
      SUM(CASE WHEN laps.is_valid AND laps.lap_time > 0 THEN 1 ELSE 0 END) as validLaps,
      COALESCE(SUM(CASE WHEN laps.lap_time > 0 THEN laps.lap_time ELSE 0 END), 0) as totalTimeSec,
      COUNT(DISTINCT CASE WHEN ${carIdentity} != '' THEN json_array(sessions.game_id, ${carIdentity}) END) as uniqueCars,
      COUNT(DISTINCT CASE WHEN ${trackIdentity} != '' THEN json_array(sessions.game_id, ${trackIdentity}) END) as uniqueTracks
    FROM laps
    INNER JOIN sessions ON laps.session_id = sessions.id
    ${whereClause}
  `);

  const byTrack = await readDb.all<{ gameId: GameId; trackId: string; count: number }>(sql`
    SELECT sessions.game_id as gameId, ${trackIdentity} as trackId, COUNT(*) as count
    FROM laps
    INNER JOIN sessions ON laps.session_id = sessions.id
    ${whereClauseByTrack}
    GROUP BY sessions.game_id, ${trackIdentity}
  `);

  const row = totals[0] ?? { totalLaps: 0, validLaps: 0, totalTimeSec: 0, uniqueCars: 0, uniqueTracks: 0 };
  return {
    totalLaps: Number(row.totalLaps),
    validLaps: Number(row.validLaps),
    totalTimeSec: Number(row.totalTimeSec),
    uniqueCars: Number(row.uniqueCars),
    uniqueTracks: Number(row.uniqueTracks),
    lapsByTrack: byTrack.map((r) => ({ gameId: r.gameId, trackId: r.trackId, count: Number(r.count) })),
  };
}

/**
 * Get library laps with session metadata, newest first. Local originals and
 * borrowed imports remain viewable; personal selection uses separate filters.
 */

export async function getLaps(gameId?: GameId, limit: number = 200, sessionId?: number): Promise<LapMeta[]> {
  const filters = [sql`1=1`];
  const query = readDb.select({
    id: laps.id,
    sessionId: laps.sessionId,
    lapNumber: laps.lapNumber,
    lapTime: laps.lapTime,
    isValid: laps.isValid,
    classification: laps.classification,
    invalidReason: laps.invalidReason,
    notes: laps.notes,
    pi: laps.pi,
    carSetup: laps.carSetup,
    createdAt: laps.createdAt,
    carId: sessions.carId,
    trackId: sessions.trackId,
    tuneId: laps.tuneId,
    tuneName: tunes.name,
    gameId: sessions.gameId,
    sourceAuthorUserId: sessions.sourceAuthorUserId,
    sourceAuthorDisplayName: sessions.sourceAuthorDisplayName,
    recordedAt: laps.recordedAt,
    totalTimeMs: laps.totalTimeMs,
    sectorTimesMs: laps.sectorTimesMs,
    sectorTimes: laps.sectorTimes,
    isFavorite: laps.isFavorite,
    rawByteOffset: laps.rawByteOffset,
    rawFrameCount: laps.rawFrameCount,
    rawFile: sessions.rawFile,
    captureManifestFile: sessions.captureManifestFile,
    capturePhase: sessionCaptureSplitJobs.status,
    ownership: sessions.ownership,
    source: sessions.source,
    experimentId: laps.experimentId,
    experimentVersionId: laps.experimentVersionId,
    experimentExcluded: laps.experimentExcluded,
    experimentExcludedSource: laps.experimentExcludedSource,
    fuelPerLap: laps.fuelPerLap,
    tyreWear: laps.tyreWear,
    tyreCompound: laps.tyreCompound,
    catalogVersion: laps.catalogVersion,
    catalogHash: laps.catalogHash,
    catalogSchemaVersion: laps.catalogSchemaVersion,
    parserVersion: laps.parserVersion,
    resolverVersion: laps.resolverVersion,
    derivationVersion: laps.derivationVersion,
    runMap: timeAttackRuns.map,
    runRouteId: timeAttackRuns.routeId,
    runSplitsMs: timeAttackRuns.splitsMs,
    standaloneCaptureReady: sql<boolean>`(${sessions.captureLayoutVersion} IS NULL AND ${sessions.rawFile} IS NOT NULL AND substr(${sessions.rawFile}, -13) <> 'manifest.json' AND ${laps.rawByteOffset} IS NOT NULL AND ${laps.rawFrameCount} > 0) OR (${sessions.captureLayoutVersion} = 1 AND ${sessions.captureManifestFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 2 AND ${sessions.captureManifestFile} IS NOT NULL AND ${sessions.captureArchiveFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 3 AND ${laps.captureChunkId} IS NOT NULL AND EXISTS (SELECT 1 FROM live_capture_members m JOIN live_captures c ON c.capture_epoch = m.capture_epoch WHERE m.lap_id = ${laps.id} AND c.session_id = ${sessions.id} AND json_extract(m.descriptor, '$.id') = ${laps.captureChunkId}))`,
  })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .leftJoin(timeAttackRuns, eq(timeAttackRuns.lapId, laps.id))
    .orderBy(sessionId != null ? laps.lapNumber : desc(laps.id))
    .limit(sessionId != null ? 1_000_000 : limit);

  if (sessionId != null) filters.push(eq(sessions.gameId, gameId!), eq(laps.sessionId, sessionId));
  else if (gameId) filters.push(eq(sessions.gameId, gameId));
  const rows = await query.where(and(...filters)).all();

  return (await withLapProcessingMetadata(rows)).map(({ runMap, runRouteId, runSplitsMs, ...row }) => {
    const lap = toLapMeta(row);
    const found = runMap != null && runRouteId != null ? findAcEvoFreeRoamRoute(runMap, runRouteId) : undefined;
    if (!found) return lap;
    // Stored JSON written by insertTimeAttackRun.
    const checkpointsMs: (number | null)[] = JSON.parse(runSplitsMs!);
    const freeRoamRun: FreeRoamRunMeta = { kind: found.kind, map: runMap!, routeId: runRouteId!, routeName: found.route.name, checkpointsMs };
    // Route sectors run checkpoint to checkpoint, so time them from the splits like the route's Runs page.
    const sectorTimes = runSectorTimes(found.route, checkpointsMs, Math.round(lap.lapTime * 1000));
    return { ...lap, freeRoamRun, sectorTimes: sectorTimes.length ? sectorTimes : lap.sectorTimes };
  });
}

export async function getSessionLaps(gameId: GameId, sessionId: number): Promise<LapMeta[]> {
  return getLaps(gameId, 1_000_000, sessionId);
}
/**
 * Top valid laps for Analyse session review. SQL ranks and limits before
 * serializing rows, so the browser never receives an entire track/car history.
 */
export async function getReviewLaps(
  gameId: GameId,
  trackId: string | null,
  carId: string | null,
  limit = 5,
  sessionId?: number,
): Promise<LapMeta[]> {
  const filters = [
    eq(sessions.ownership, "mine"), localOriginalOwner, eq(laps.driverAttribution, "Self"),
    eq(sessions.gameId, gameId), eq(laps.isValid, true), paceLapCondition(), sql`${laps.lapTime} > 0`, sql`${sessions.rawFile} IS NOT NULL`,
  ];
  if (sessionId != null) filters.push(eq(laps.sessionId, sessionId));
  else {
    if (trackId != null) filters.push(eq(sessions.trackId, trackId));
    if (carId != null) filters.push(eq(sessions.carId, carId));
  }
  const rows = await readDb
    .select({
      id: laps.id,
      sessionId: laps.sessionId,
      lapNumber: laps.lapNumber,
      lapTime: laps.lapTime,
      isValid: laps.isValid,
      classification: laps.classification,
      invalidReason: laps.invalidReason,
      notes: laps.notes,
      createdAt: laps.createdAt,
      pi: laps.pi,
      carSetup: laps.carSetup,
      tuneId: laps.tuneId,
      tuneName: tunes.name,
      carId: sessions.carId,
      trackId: sessions.trackId,
      gameId: sessions.gameId,
      sourceAuthorUserId: sessions.sourceAuthorUserId,
      sourceAuthorDisplayName: sessions.sourceAuthorDisplayName,
      recordedAt: laps.recordedAt,
      totalTimeMs: laps.totalTimeMs,
      sectorTimes: laps.sectorTimes,
      sectorTimesMs: laps.sectorTimesMs,
      isFavorite: laps.isFavorite,
      rawByteOffset: laps.rawByteOffset,
      rawFrameCount: laps.rawFrameCount,
      rawFile: sessions.rawFile,
      ownership: sessions.ownership,
      source: sessions.source,
      experimentId: laps.experimentId,
      experimentVersionId: laps.experimentVersionId,
      experimentExcluded: laps.experimentExcluded,
      experimentExcludedSource: laps.experimentExcludedSource,
      fuelPerLap: laps.fuelPerLap,
      tyreWear: laps.tyreWear,
      tyreCompound: laps.tyreCompound,
      catalogVersion: laps.catalogVersion,
      catalogHash: laps.catalogHash,
      catalogSchemaVersion: laps.catalogSchemaVersion,
      parserVersion: laps.parserVersion,
      resolverVersion: laps.resolverVersion,
      derivationVersion: laps.derivationVersion,
      standaloneCaptureReady: sql<boolean>`(${sessions.captureLayoutVersion} IS NULL AND ${sessions.rawFile} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 1 AND ${sessions.captureManifestFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 2 AND ${sessions.captureManifestFile} IS NOT NULL AND ${sessions.captureArchiveFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 3 AND ${laps.captureChunkId} IS NOT NULL AND EXISTS (SELECT 1 FROM live_capture_members m JOIN live_captures c ON c.capture_epoch = m.capture_epoch WHERE m.lap_id = ${laps.id} AND c.session_id = ${sessions.id} AND json_extract(m.descriptor, '$.id') = ${laps.captureChunkId}))`,
    })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .where(and(...filters))
    .orderBy(laps.lapTime, desc(laps.id))
    .limit(Math.max(1, Math.min(limit, 20)))
    .all();
  return (await withLapProcessingMetadata(rows)).map(toLapMeta);
}
/**
 * Every lap in a driver-profile scope, newest first — deliberately unlimited.
 *
 * The car/track predicate is pushed into SQL rather than applied to a capped
 * `getLaps()` page: filtering after a LIMIT silently truncates a deep history,
 * so a "global" profile would quietly stop being global once the driver had
 * more laps than the page size. These are metadata rows only (no telemetry
 * decode), so the scan is cheap; the expensive per-lap frame decode is bounded
 * separately by MAX_PROFILE_LAPS in driver-profile-aggregate.ts.
 */
export async function getLapMetaForProfileScope(gameId: GameId, carId?: string, trackId?: string, routeId?: string): Promise<LapMeta[]> {
  const filters = [
    eq(sessions.gameId, gameId), eq(sessions.ownership, "mine"), localOriginalOwner, eq(laps.driverAttribution, "Self"),
  ];
  if (carId != null) filters.push(eq(sessions.carId, carId));
  if (trackId != null) filters.push(eq(sessions.trackId, trackId));
  if (routeId != null) filters.push(sql`EXISTS (SELECT 1 FROM time_attack_runs tar WHERE tar.lap_id = ${laps.id} AND tar.route_id = ${routeId})`);

  const rows = await readDb
    .select({
      id: laps.id,
      sessionId: laps.sessionId,
      lapNumber: laps.lapNumber,
      lapTime: laps.lapTime,
      isValid: laps.isValid,
      classification: laps.classification,
      invalidReason: laps.invalidReason,
      notes: laps.notes,
      pi: laps.pi,
      carSetup: laps.carSetup,
      createdAt: laps.createdAt,
      carId: sessions.carId,
      trackId: sessions.trackId,
      tuneId: laps.tuneId,
      tuneName: tunes.name,
      gameId: sessions.gameId,
      sourceAuthorUserId: sessions.sourceAuthorUserId,
      sourceAuthorDisplayName: sessions.sourceAuthorDisplayName,
      recordedAt: laps.recordedAt,
      totalTimeMs: laps.totalTimeMs,
      sectorTimes: laps.sectorTimes,
      sectorTimesMs: laps.sectorTimesMs,
      isFavorite: laps.isFavorite,
      rawByteOffset: laps.rawByteOffset,
      rawFrameCount: laps.rawFrameCount,
      rawFile: sessions.rawFile,
      captureManifestFile: sessions.captureManifestFile,
      capturePhase: sessionCaptureSplitJobs.status,
      ownership: sessions.ownership,
      source: sessions.source,
      experimentId: laps.experimentId,
      experimentVersionId: laps.experimentVersionId,
      experimentExcluded: laps.experimentExcluded,
      experimentExcludedSource: laps.experimentExcludedSource,
      fuelPerLap: laps.fuelPerLap,
      tyreWear: laps.tyreWear,
      tyreCompound: laps.tyreCompound,
      standaloneCaptureReady: sql<boolean>`(${sessions.captureLayoutVersion} IS NULL AND ${sessions.rawFile} IS NOT NULL AND substr(${sessions.rawFile}, -13) <> 'manifest.json' AND ${laps.rawByteOffset} IS NOT NULL AND ${laps.rawFrameCount} > 0) OR (${sessions.captureLayoutVersion} = 1 AND ${sessions.captureManifestFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 2 AND ${sessions.captureManifestFile} IS NOT NULL AND ${sessions.captureArchiveFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 3 AND ${laps.captureChunkId} IS NOT NULL AND EXISTS (SELECT 1 FROM live_capture_members m JOIN live_captures c ON c.capture_epoch = m.capture_epoch WHERE m.lap_id = ${laps.id} AND c.session_id = ${sessions.id} AND json_extract(m.descriptor, '$.id') = ${laps.captureChunkId}))`,
    })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .where(and(...filters))
    .orderBy(desc(laps.id))
    .all();

  return (await withLapProcessingMetadata(rows)).map(toLapMeta);
}

/**
 * Laps explicitly linked to a tuning session (migration v25), newest-first.
 * Joined to sessions for car/track/game exactly like getLaps. This is the
 * authoritative membership query — it replaces the old created-at time-window
 * heuristic, so a tuning session correctly gathers its laps across ANY number
 * of race sessions (multiple stints) and never over-includes unrelated laps.
 *
 * Laps recorded before v25 (or while no tuning session was active) have
 * experiment_id = NULL and are therefore excluded — the link is opt-in
 * going forward.
 */

export type LapSummary = {
  lapId: number;
  lapNumber: number;
  lapTime: number;
  carId: string;
  pi: number;
  gameId: GameId;
  sessionId: number;
  createdAt: string;
  sectorTimes: number[] | null;
  nativeSectorTimes: number[] | null;
  isValid: boolean;
  classification: LapMeta["classification"];
  invalidReason: string | null;
  notes: string | null;
  tyreCompound: string | null;
  processing: ProcessingMetadata;
};

export async function getLapSummariesByTrack(trackId: string, gameId?: GameId): Promise<LapSummary[]> {
  const query = readDb
    .select({
      lapId: laps.id,
      lapNumber: laps.lapNumber,
      lapTime: laps.lapTime,
      carId: sessions.carId,
      pi: laps.pi,
      gameId: sessions.gameId,
      sessionId: laps.sessionId,
      createdAt: laps.createdAt,
      sectorTimes: laps.sectorTimes,
      nativeSectorTimes: laps.nativeSectorTimes,
      isValid: laps.isValid,
      classification: laps.classification,
      invalidReason: laps.invalidReason,
      notes: laps.notes,
      tyreCompound: laps.tyreCompound,
    })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(gameId ? and(eq(sessions.trackId, trackId), eq(sessions.gameId, gameId)) : eq(sessions.trackId, trackId))
    .orderBy(desc(laps.id));

  const rows = await query.all();
  const eligibleRows = rows.filter((row) => (row.lapTime ?? 0) > 0);
  const processingByLapId = new Map<number, ProcessingMetadata>(
    (await getLapProcessingByIds(eligibleRows.map(({ lapId }) => lapId)))
      .map(({ id, processing }) => [id, processing] as const),
  );
  return eligibleRows
    .filter((row) => processingByLapId.has(row.lapId))
    .map((row) => ({
      lapId: row.lapId,
      lapNumber: row.lapNumber ?? 0,
      lapTime: row.lapTime,
      carId: row.carId,
      pi: row.pi ?? 0,
      gameId: decodeGameId(row.gameId),
      sessionId: row.sessionId,
      createdAt: row.createdAt,
      sectorTimes: row.sectorTimes ?? null,
      nativeSectorTimes: row.nativeSectorTimes ?? null,
      isValid: Boolean(row.isValid),
      classification: row.classification,
      invalidReason: row.invalidReason ?? null,
      notes: row.notes ?? null,
      tyreCompound: row.tyreCompound || null,
      processing: processingByLapId.get(row.lapId)!,
    }));
}

type LapMetadataRow = {
  id: number;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: number | boolean;
  invalidReason: string | null;
  classification: LapMeta["classification"];
  isFavorite: number | boolean;
  createdAt: string;
  rawFile: string | null;
  rawByteOffset: number | null;
  rawFrameCount: number | null;
  sourceAuthorUserId?: string | null;
  source?: string | null;
  sourceAuthorDisplayName?: string | null;
  recordedAt?: string | null;
  totalTimeMs?: number | null;
  sectorTimesMs?: number[] | null;
  captureManifestFile?: string | null;
  captureArchiveFile?: string | null;
  captureLayoutVersion?: number | null;
  captureChunkId?: string | null;
  capturePhase?: SessionCaptureSplitPhase | null;
  captureFormatVersion: number | null;
  carId: string;
  trackId: string;
  tuneId: number | null;
  tuneName: string | null;
  experimentId: number | null;
  experimentVersionId: number | null;
  gameId: string;
  ownership: string | null;
  carSetup: string | null;
  sectorTimes: number[] | null;
  catalogVersion: string | null;
  catalogHash: string | null;
  catalogSchemaVersion: string | null;
  parserVersion: string | null;
  resolverVersion: string | null;
  derivationVersion: string | null;
  standaloneCaptureReady?: boolean | number | null;
};

async function getLapMetadataRow(id: number): Promise<LapMetadataRow | undefined> {
  return readDb.select({
    id: laps.id, sessionId: laps.sessionId, lapNumber: laps.lapNumber, lapTime: laps.lapTime,
    isValid: laps.isValid, invalidReason: laps.invalidReason, classification: laps.classification, isFavorite: laps.isFavorite, createdAt: laps.createdAt, rawByteOffset: laps.rawByteOffset,
    rawFrameCount: laps.rawFrameCount, rawFile: sessions.rawFile, source: sessions.source,
    carId: sessions.carId, trackId: sessions.trackId,
    sourceAuthorUserId: sessions.sourceAuthorUserId, sourceAuthorDisplayName: sessions.sourceAuthorDisplayName,
    recordedAt: laps.recordedAt,
    totalTimeMs: laps.totalTimeMs, sectorTimesMs: laps.sectorTimesMs,
    captureManifestFile: sessions.captureManifestFile, captureLayoutVersion: sessions.captureLayoutVersion, captureChunkId: laps.captureChunkId,
    capturePhase: sessionCaptureSplitJobs.status,
    captureFormatVersion: sessions.captureFormatVersion,
    captureArchiveFile: sessions.captureArchiveFile,
    tuneId: laps.tuneId, tuneName: tunes.name, gameId: sessions.gameId,
    experimentId: laps.experimentId, experimentVersionId: laps.experimentVersionId,
    ownership: sessions.ownership, carSetup: laps.carSetup,
    sectorTimes: laps.sectorTimes, catalogVersion: laps.catalogVersion, catalogHash: laps.catalogHash,
    catalogSchemaVersion: laps.catalogSchemaVersion, parserVersion: laps.parserVersion,
    resolverVersion: laps.resolverVersion, derivationVersion: laps.derivationVersion,
    standaloneCaptureReady: sql<boolean>`(${sessions.captureLayoutVersion} IS NULL AND ${sessions.rawFile} IS NOT NULL AND substr(${sessions.rawFile}, -13) <> 'manifest.json' AND ${laps.rawByteOffset} IS NOT NULL AND ${laps.rawFrameCount} > 0) OR (${sessions.captureLayoutVersion} = 1 AND ${sessions.captureManifestFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 2 AND ${sessions.captureManifestFile} IS NOT NULL AND ${sessions.captureArchiveFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 3 AND ${laps.captureChunkId} IS NOT NULL AND EXISTS (SELECT 1 FROM live_capture_members m JOIN live_captures c ON c.capture_epoch = m.capture_epoch WHERE m.lap_id = ${laps.id} AND c.session_id = ${sessions.id} AND json_extract(m.descriptor, '$.id') = ${laps.captureChunkId}))`,
  })
    .from(laps).innerJoin(sessions, eq(laps.sessionId, sessions.id)).leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .where(eq(laps.id, id)).get();
}

export type LapIdentity = { id: number; sessionId: number; gameId: GameId };

export async function getLapIdentitiesByIds(ids: readonly number[]): Promise<LapIdentity[]> {
  if (ids.length === 0) return [];
  const rows = await readDb.select({ id: laps.id, sessionId: laps.sessionId, gameId: sessions.gameId })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(inArray(laps.id, [...ids]))
    .all();
  return rows.map((row) => ({ ...row, gameId: decodeGameId(row.gameId) }));
}

export type LapProcessingIdentity = LapIdentity & { processing: ProcessingMetadata };

export async function getLapProcessingByIds(ids: readonly number[]): Promise<LapProcessingIdentity[]> {
  if (ids.length === 0) return [];
  const rows = await readDb.select({
    id: laps.id,
    sessionId: laps.sessionId,
    gameId: sessions.gameId,
    rawFile: sessions.rawFile,
    captureManifestFile: sessions.captureManifestFile,
    capturePhase: sessionCaptureSplitJobs.status,
  })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .where(inArray(laps.id, [...ids]))
    .all();
  const projected = await withLapProcessingMetadata(rows);
  return projected.map(({ id, sessionId, gameId, processing }) => ({
    id,
    sessionId,
    gameId: decodeGameId(gameId),
    processing,
  }));
}

export async function getLapMetaById(
  id: number,
  knownProcessing?: ProcessingMetadata,
): Promise<(LapMeta & { telemetry: TelemetryPacket[]; rawFile: string | null; source: "motec" | null; rawByteOffset: number | null; rawFrameCount: number | null; captureFormatVersion: number | null }) | null> {
  const row = await getLapMetadataRow(id);
  if (!row) return null;
  const [projected] = knownProcessing
    ? [{ ...row, processing: knownProcessing }]
    : await withLapProcessingMetadata([row]);
  return { ...buildLapResult(projected!, []), invalidReason: row.invalidReason ?? undefined, rawFile: row.rawFile ?? null, source: row.source === "motec" ? "motec" : null, rawByteOffset: row.rawByteOffset, rawFrameCount: row.rawFrameCount, captureFormatVersion: row.captureFormatVersion, experimentId: row.experimentId, experimentVersionId: row.experimentVersionId };
}

export async function getLapById(
  id: number,
  knownProcessing?: ProcessingMetadata,
): Promise<LapWithTelemetry | null> {
  const storedRow = await getLapMetadataRow(id);
  if (!storedRow) return null;
  const row = knownProcessing
    ? { ...storedRow, processing: knownProcessing }
    : (await withLapProcessingMetadata([storedRow]))[0]!;
  const cached = cacheGet(id);
  const live = row.captureLayoutVersion === 3
    ? await getLiveLapCaptureSnapshot(row.sessionId, row.id)
    : null;
  const hasPublishedLayout = row.captureLayoutVersion != null;
  if (hasPublishedLayout && row.captureLayoutVersion !== 1 && row.captureLayoutVersion !== 2 && row.captureLayoutVersion !== 3) {
    return { ...buildLapResult(row, []), parseError: `Unsupported capture layout version: ${row.captureLayoutVersion}` };
  }
  if (hasPublishedLayout && row.captureLayoutVersion !== 3 && (!row.captureManifestFile || (row.captureLayoutVersion === 2 && !row.captureArchiveFile))) {
    return { ...buildLapResult(row, []), parseError: "Incomplete capture bundle references" };
  }
  if (hasPublishedLayout && row.captureLayoutVersion !== 3 && !row.captureChunkId) return buildLapResult(row, []);
  if (cached && !hasPublishedLayout) return buildLapResult(row, cached);
  if (row.captureLayoutVersion == null && !(row.rawFile != null && !row.rawFile.endsWith("manifest.json") && row.rawByteOffset != null && (row.rawFrameCount ?? 0) > 0)) return buildLapResult(row, []);

  let telemetry: TelemetryPacket[] = [];
  let parseError: string | undefined;
  let publicationIdentity: string | undefined;
  if (row.captureLayoutVersion === 3 && live) {
    try {
      const resolved = resolveLiveLapCaptureArtifact(live.archivePath, live.snapshot);
      publicationIdentity = resolved.publicationIdentity;
      const publishedCached = cacheGet(id, publicationIdentity);
      if (publishedCached) return buildLapResult(row, publishedCached);
      telemetry = await parseRawLapFrames({ rawFile: resolved.path, artifact: resolved.artifact, source: null, gameId: decodeGameId(row.gameId), carId: row.carId, trackId: row.trackId }, resolved.chunk.ownedFrameByteOffset!, resolved.chunk.ownedFrameCount!);
    } catch (err) { parseError = err instanceof Error ? err.message : String(err); }
  } else if ((row.captureLayoutVersion === 1 || row.captureLayoutVersion === 2) && row.captureManifestFile && row.captureChunkId) {
    try {
      const resolved = await resolveLapCaptureArtifact(row.captureManifestFile, row.captureChunkId, row.id, row);
      const { path, artifact, chunk } = resolved;
      let companionComplete = false;
      let companionRevision: string | undefined;
      if (row.gameId === "lmu" && row.rawFile && row.rawByteOffset != null && row.rawFrameCount != null) {
        try {
          const retention = await readLmuOpponentRetention(row.rawFile, { verifyIntegrity: false });
          companionComplete = retention.opponentAvailability === "complete";
          if (companionComplete) companionRevision = retention.sourceRevision;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      publicationIdentity = companionComplete
        ? `${resolved.publicationIdentity}\0companion:${companionRevision}`
        : resolved.publicationIdentity;
      const publishedCached = cacheGet(id, publicationIdentity);
      if (publishedCached) return buildLapResult(row, publishedCached);
      telemetry = companionComplete
        ? await parseRawLapFrames(
          { rawFile: row.rawFile!, source: row.source ?? null, gameId: "lmu", carId: row.carId, trackId: row.trackId, captureFormatVersion: row.captureFormatVersion },
          row.rawByteOffset!, row.rawFrameCount!,
        )
        : await parseRawLapFrames({ rawFile: path, artifact, source: null, gameId: decodeGameId(row.gameId), carId: row.carId, trackId: row.trackId }, chunk.ownedFrameByteOffset!, chunk.ownedFrameCount!);
    } catch (err) { parseError = err instanceof Error ? err.message : String(err); }
  } else if (row.captureLayoutVersion == null && row.rawFile != null && row.rawByteOffset != null && row.rawFrameCount != null) {
    try {
      telemetry = await parseRawLapFrames(
        { rawFile: row.rawFile, source: row.source === "motec" || row.source === "ibt" ? row.source : null, gameId: decodeGameId(row.gameId), carId: row.carId, trackId: row.trackId, captureFormatVersion: row.captureFormatVersion },
        row.rawByteOffset, row.rawFrameCount,
      );
    } catch (err) {
      if (err instanceof LapParseError) {
        console.error(`[DB] Lap ${id} parse failed (${err.details.reason}): ${err.message}`, err.details);
        parseError = err.message;
      } else {
        console.error(`[DB] Failed to parse raw frames for lap ${id}:`, err);
        parseError = err instanceof Error ? err.message : String(err);
      }
    }
  }
  if (telemetry.length > 0) cacheSet(id, telemetry, publicationIdentity);
  if (row.captureLayoutVersion != null && telemetry.length === 0 && !parseError) {
    parseError = "Unable to resolve published capture bundle";
  }
  const result = buildLapResult(row, telemetry);
  return parseError ? { ...result, parseError } : result;
}

type LapResultRow = {
  invalidReason?: string | null;
  processing: ProcessingMetadata;
  id: number;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: number | boolean;
  classification: LapMeta["classification"];
  createdAt: string;
  isFavorite: number | boolean;
  carId: string;
  trackId: string;
  tuneId: number | null;
  tuneName: string | null;
  gameId: string;
  carSetup: string | null;
  sectorTimes: number[] | null;
  catalogVersion: string | null;
  catalogHash: string | null;
  catalogSchemaVersion: string | null;
  parserVersion: string | null;
  resolverVersion: string | null;
  derivationVersion: string | null;
  rawFile?: string | null;
  ownership?: string | null;
  rawByteOffset?: number | null;
  rawFrameCount?: number | null;
  source?: string | null;
  sourceAuthorUserId?: string | null;
  sourceAuthorDisplayName?: string | null;
  recordedAt?: string | null;
  totalTimeMs?: number | null;
  sectorTimesMs?: number[] | null;
  captureLayoutVersion?: number | null;
  captureManifestFile?: string | null;
  captureArchiveFile?: string | null;
  captureChunkId?: string | null;
  standaloneCaptureReady?: boolean | number | null;
};

export type LapWithTelemetry = LapMeta & { gameId: GameId; telemetry: TelemetryPacket[]; parseError?: string };

function buildLapResult(
  row: LapResultRow,
  telemetry: TelemetryPacket[]
): LapWithTelemetry {
  return {
    id: row.id,
    processing: row.processing,
    sessionId: row.sessionId,
    lapNumber: row.lapNumber,
    lapTime: row.lapTime,
    isValid: Boolean(row.isValid),
    invalidReason: row.invalidReason ?? undefined,
    classification: row.classification,
    isFavorite: Boolean(row.isFavorite),
    telemetryAvailable: Boolean(row.standaloneCaptureReady),
    standaloneCaptureReady: row.standaloneCaptureReady == null ? undefined : Boolean(row.standaloneCaptureReady),
    carId: row.carId,
    trackId: row.trackId,
    createdAt: row.createdAt,
    sourceAuthorDisplayName: row.sourceAuthorDisplayName ?? null,
    recordedAt: row.recordedAt ?? null,
    totalTimeMs: row.totalTimeMs ?? null,
    sectorTimesMs: row.sectorTimesMs ?? null,
    sourceAuthorUserId: row.sourceAuthorUserId ?? null,
    ownership: row.ownership === "others" ? "others" : "mine",
    source: (row.source as "motec" | "cloud-import" | null) ?? null,
    tuneId: row.tuneId ?? undefined,
    tuneName: row.tuneName ?? undefined,
    gameId: decodeGameId(row.gameId),
    carSetup: row.carSetup ?? undefined,
    sectorTimes: row.sectorTimes ?? undefined,
    catalogVersion: row.catalogVersion ?? undefined,
    catalogHash: row.catalogHash ?? undefined,
    catalogSchemaVersion: row.catalogSchemaVersion ?? undefined,
    parserVersion: row.parserVersion ?? undefined,
    resolverVersion: row.resolverVersion ?? undefined,
    derivationVersion: row.derivationVersion ?? undefined,
    telemetry,
  };
}


/**
 * Load several laps' telemetry at once, decoding each session's laps in a single
 * forward pass (parseSessionLapsBatched) instead of one re-warming parse per lap.
 * Serves telemetryCache hits directly and populates the cache for every lap it
 * decodes — so callers that later re-request a lap individually (e.g. the client
 * /api/laps/:id fetches) hit warm cache. Returns results in the requested id
 * order. Laps the batch pass can't resolve fall back to getLapById.
 */

export async function getLapsByIds(
  ids: number[],
  options: {
    readonly parallelSessionDecodes?: boolean;
    readonly processingByLapId?: ReadonlyMap<number, ProcessingMetadata>;
    /** Bulk one-pass readers set false so their laps are collectable as soon as they are dropped. */
    readonly cacheTelemetry?: boolean;
  } = {},
): Promise<LapWithTelemetry[]> {
  if (ids.length === 0) return [];
  const cacheTelemetry = options.cacheTelemetry ?? true;

  const queryRows = await readDb
    .select({
      id: laps.id,
      sessionId: laps.sessionId,
      lapNumber: laps.lapNumber,
      lapTime: laps.lapTime,
      isValid: laps.isValid,
      invalidReason: laps.invalidReason,
      classification: laps.classification,
      isFavorite: laps.isFavorite,
      createdAt: laps.createdAt,
      carId: sessions.carId,
      trackId: sessions.trackId,
      rawFile: sessions.rawFile,
      rawByteOffset: laps.rawByteOffset,
      rawFrameCount: laps.rawFrameCount,
      source: sessions.source,
      sourceAuthorDisplayName: sessions.sourceAuthorDisplayName,
      sourceAuthorUserId: sessions.sourceAuthorUserId,
      recordedAt: laps.recordedAt,
      captureManifestFile: sessions.captureManifestFile,
      capturePhase: sessionCaptureSplitJobs.status,
      captureArchiveFile: sessions.captureArchiveFile,
      captureLayoutVersion: sessions.captureLayoutVersion,
      captureChunkId: laps.captureChunkId,
      captureFormatVersion: sessions.captureFormatVersion,
      tuneId: laps.tuneId,
      tuneName: tunes.name,
      gameId: sessions.gameId,
      ownership: sessions.ownership,
      carSetup: laps.carSetup,
      totalTimeMs: laps.totalTimeMs,
      sectorTimes: laps.sectorTimes,
      sectorTimesMs: laps.sectorTimesMs,
      catalogVersion: laps.catalogVersion,
      catalogHash: laps.catalogHash,
      catalogSchemaVersion: laps.catalogSchemaVersion,
      parserVersion: laps.parserVersion,
      resolverVersion: laps.resolverVersion,
      derivationVersion: laps.derivationVersion,
      standaloneCaptureReady: sql<boolean>`(${sessions.captureLayoutVersion} IS NULL AND ${sessions.rawFile} IS NOT NULL AND substr(${sessions.rawFile}, -13) <> 'manifest.json' AND ${laps.rawByteOffset} IS NOT NULL AND ${laps.rawFrameCount} > 0) OR (${sessions.captureLayoutVersion} = 1 AND ${sessions.captureManifestFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 2 AND ${sessions.captureManifestFile} IS NOT NULL AND ${sessions.captureArchiveFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 3 AND ${laps.captureChunkId} IS NOT NULL AND EXISTS (SELECT 1 FROM live_capture_members m JOIN live_captures c ON c.capture_epoch = m.capture_epoch WHERE m.lap_id = ${laps.id} AND c.session_id = ${sessions.id} AND json_extract(m.descriptor, '$.id') = ${laps.captureChunkId}))`,
    })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .where(inArray(laps.id, ids))
    .all();
  const rows = await withLapProcessingMetadata(queryRows, options.processingByLapId);

  const rowById = new Map(rows.map((r) => [r.id, r]));

  // Concurrent review queries (line spread + aligned telemetry) often request
  // same raw session/lap set. Share decode promise to avoid duplicate BIN work.
  type BatchMeta = { id: number; rawByteOffset: number; rawFrameCount: number };
  type BatchGroup = { source: string | null; gameId: GameId; carId: string; trackId: string; captureFormatVersion: number | null; metas: BatchMeta[] };
  const decoded = new Map<number, TelemetryPacket[]>();
  const bySession = new Map<string, BatchGroup>();

  for (const row of rows) {
    if (row.captureLayoutVersion != null) {
      if (row.captureLayoutVersion === 3) {
        try {
          const live = await getLiveLapCaptureSnapshot(row.sessionId, row.id);
          if (live) {
            const resolved = resolveLiveLapCaptureArtifact(live.archivePath, live.snapshot);
            const cached = cacheGet(row.id, resolved.publicationIdentity);
            const telemetry = cached ?? await parseRawLapFrames(
              { rawFile: resolved.path, artifact: resolved.artifact, source: null, gameId: decodeGameId(row.gameId), carId: row.carId, trackId: row.trackId },
              resolved.chunk.ownedFrameByteOffset!, resolved.chunk.ownedFrameCount!,
            );
            if (!cached && cacheTelemetry) cacheSet(row.id, telemetry, resolved.publicationIdentity);
            decoded.set(row.id, telemetry);
          }
        } catch (err) { console.error(`[DB] Live bundle decode failed for lap ${row.id}:`, err); }
        continue;
      }
      if ((row.captureLayoutVersion !== 1 && row.captureLayoutVersion !== 2) || !row.captureManifestFile) {
        decoded.set(row.id, []);
        continue;
      }
      if (!row.captureChunkId) {
        decoded.set(row.id, []);
        continue;
      }
      try {
        const { path, artifact, chunk, publicationIdentity } = await resolveLapCaptureArtifact(row.captureManifestFile, row.captureChunkId, row.id, row);
        const cached = cacheGet(row.id, publicationIdentity);
        if (cached) decoded.set(row.id, cached);
        else {
          const telemetry = await parseRawLapFrames(
            { rawFile: path, artifact, source: null, gameId: decodeGameId(row.gameId), carId: row.carId, trackId: row.trackId },
            chunk.ownedFrameByteOffset!, chunk.ownedFrameCount!,
          );
          if (cacheTelemetry) cacheSet(row.id, telemetry, publicationIdentity);
          decoded.set(row.id, telemetry);
        }
      } catch (err) {
        console.error(`[DB] Bundle decode failed for lap ${row.id}:`, err);
      }
      continue;
    }
    if (row.rawFile == null || row.rawFile.endsWith("manifest.json") || row.rawByteOffset == null || (row.rawFrameCount ?? 0) <= 0) {
      decoded.set(row.id, []);
      continue;
    }
    const cached = cacheGet(row.id);
    if (cached) {
      decoded.set(row.id, cached);
      continue;
    }
    if (row.rawByteOffset != null && row.rawFrameCount != null && row.rawFile) {
      let group = bySession.get(row.rawFile);
      if (!group) {
        group = { source: row.source, gameId: decodeGameId(row.gameId), carId: row.carId, trackId: row.trackId, captureFormatVersion: row.captureFormatVersion, metas: [] };
        bySession.set(row.rawFile, group);
      }
      group.metas.push({ id: row.id, rawByteOffset: row.rawByteOffset, rawFrameCount: row.rawFrameCount });
    }
  }

  const parseGroup = (rawFile: string, group: BatchGroup) => parseSessionLapsBatched(
    { rawFile, source: group.source, gameId: group.gameId, carId: group.carId, trackId: group.trackId, captureFormatVersion: group.captureFormatVersion },
    group.metas,
  );
  const decodeSession = async (rawFile: string, group: BatchGroup) => {
    if (!cacheTelemetry) {
      try {
        for (const [lapId, telemetry] of await parseGroup(rawFile, group)) decoded.set(lapId, telemetry);
      } catch (err) {
        console.error(`[DB] Batch decode failed for ${rawFile}, falling back per-lap:`, err);
      }
      return;
    }
    const key = `${rawFile}:${group.metas.map((meta) => meta.id).sort((a, b) => a - b).join(",")}`;
    const existing = inFlightSessionDecodes.get(key);
    if (existing) {
      await existing;
      for (const meta of group.metas) {
        const telemetry = cacheGet(meta.id);
        if (telemetry) decoded.set(meta.id, telemetry);
      }
      return;
    }
    const decode = (async () => {
      try {
        const batch = await parseGroup(rawFile, group);
        for (const [lapId, telemetry] of batch) cacheSet(lapId, telemetry);
      } catch (err) {
        console.error(`[DB] Batch decode failed for ${rawFile}, falling back per-lap:`, err);
      }
    })();
    inFlightSessionDecodes.set(key, decode);
    await decode;
    inFlightSessionDecodes.delete(key);
    for (const meta of group.metas) {
      const telemetry = cacheGet(meta.id);
      if (telemetry) decoded.set(meta.id, telemetry);
    }
  };

  if (options.parallelSessionDecodes) {
    await Promise.all([...bySession.entries()].map(([rawFile, group]) => decodeSession(rawFile, group)));
  } else {
    for (const [rawFile, group] of bySession) await decodeSession(rawFile, group);
  }

  // Assemble in requested order; fall back to getLapById for anything the batch
  // pass didn't resolve (unaligned offset, batch error, or a bad lap).
  const results: LapWithTelemetry[] = [];
  const fallbackIds = ids.filter((id) => rowById.has(id) && !decoded.has(id));
  const fallbacks = options.parallelSessionDecodes
    ? await Promise.all(fallbackIds.map((id) => getLapById(id, rowById.get(id)!.processing)))
    : [];
  const fallbackById = new Map(fallbackIds.map((id, index) => [id, fallbacks[index]]));
  for (const id of ids) {
    const row = rowById.get(id);
    if (!row) continue;
    const telemetry = decoded.get(id);
    if (telemetry) {
      results.push(buildLapResult(row, telemetry));
    } else {
      const lap = options.parallelSessionDecodes ? fallbackById.get(id) : await getLapById(id, row.processing);
      if (lap) results.push(lap);
    }
  }
  return results;
}

export async function getLapsRaw(ids?: number[]) {
  const base = readDb.select({
    id: laps.id,
    sessionId: laps.sessionId,
    lapNumber: laps.lapNumber,
    createdAt: laps.createdAt,
    lapTime: laps.lapTime,
    isValid: laps.isValid,
    sectorTimes: laps.sectorTimes,
    pi: laps.pi,
    rawByteOffset: laps.rawByteOffset,
    rawFrameCount: laps.rawFrameCount,
    rawFile: sessions.rawFile,
    source: sessions.source,
    captureManifestFile: sessions.captureManifestFile,
    captureLayoutVersion: sessions.captureLayoutVersion,
    captureArchiveFile: sessions.captureArchiveFile,
    captureChunkId: laps.captureChunkId,
    carId: sessions.carId,
    trackId: sessions.trackId,
    gameId: sessions.gameId,
    captureFormatVersion: sessions.captureFormatVersion,
    catalogVersion: laps.catalogVersion,
    catalogHash: laps.catalogHash,
    catalogSchemaVersion: laps.catalogSchemaVersion,
    parserVersion: laps.parserVersion,
    resolverVersion: laps.resolverVersion,
    derivationVersion: laps.derivationVersion,
  })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id));

  const rows = ids && ids.length > 0 ? await base.where(inArray(laps.id, ids)).all() : await base.all();
  return rows.map((row) => ({ ...row, gameId: decodeGameId(row.gameId) }));
}


export async function getLapCountsByTrack(gameId: GameId): Promise<Map<string, number>> {
  const rows = await readDb.select({ trackId: sessions.trackId, count: sql<number>`count(*)` })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(eq(sessions.gameId, gameId), sql`COALESCE(${sessions.ownership}, 'mine') != 'others'`, sql`${sessions.trackId} != ''`))
    .groupBy(sessions.trackId)
    .all();
  return new Map(rows.map((r) => [r.trackId, Number(r.count)]));
}

// ---------------------------------------------------------------------------
// Driver profiles (cached summary snapshots)
// ---------------------------------------------------------------------------
