import { cacheGet, cacheSet, LapParseError, parseRawLapFrames, parseSessionLapsBatched } from "./telemetry-replay-storage";
import { resolveLapCaptureArtifact, type SessionCaptureSource } from "../session-capture/source-loader";
import { decodeGameId, mergeLapProcessingMetadata, toLapMeta } from "@raceiq/db/lap-meta";
import { eq, desc, gt, and, sql, inArray } from "drizzle-orm";
import { readDb } from "@raceiq/db";
import { sessions, laps, tunes, localAccountOwner, sessionCaptureSplitJobs, timeAttackRuns } from "@raceiq/db/schema";
import { lapMetaSelection, lapVersionSelection } from "@raceiq/db/lap-selections";
import { findAcEvoFreeRoamRoute, runSectorTimes } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { FreeRoamRunMeta, LapMeta, ProcessingMetadata, SessionCaptureSplitPhase } from "@raceiq/shared/racing/sessions/types";
import { getLiveLapCaptureSnapshot } from "./live-capture-queries";
import { resolveLiveLapCaptureArtifact } from "../session-capture/source-loader";
import { resolve } from "node:path";
import { getLmuOpponentProcessingBySource } from "../session-capture/lmu-opponent-index-runtime";
const inFlightSessionDecodes = new Map<string, Promise<void>>();
const localOriginalOwner = sql`(${sessions.ownerUserId} IS NULL OR ${sessions.ownerUserId} = (SELECT ${localAccountOwner.onlineUserId} FROM ${localAccountOwner} WHERE ${localAccountOwner.id} = 1))`;
/** A lap counts as the driver's own unless the game shows someone else drove: most games never say who is driving. */
const ownLap = sql`(${laps.driverAttribution} = 'Self' OR (COALESCE(${laps.driverAttribution}, 'Unknown') = 'Unknown' AND NOT EXISTS (
  SELECT 1 FROM json_each(COALESCE(NULLIF(${laps.driverAttributionStints}, '[]'), ${sessions.driverAttributionStints}, '[]')) AS stint
  WHERE json_extract(stint.value, '$.attribution') = 'Other')))`;

const personalLap = sql`${sessions.ownership} = 'mine' AND ${localOriginalOwner} AND ${ownLap}`;

const READY_PROCESSING: ProcessingMetadata = { state: "ready", stage: null, error: null };

const standaloneCaptureReady = sql<boolean>`(${sessions.captureLayoutVersion} IS NULL AND ${sessions.rawFile} IS NOT NULL AND substr(${sessions.rawFile}, -13) <> 'manifest.json' AND ${laps.rawByteOffset} IS NOT NULL AND ${laps.rawFrameCount} > 0) OR (${sessions.captureLayoutVersion} = 1 AND ${sessions.captureManifestFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 2 AND ${sessions.captureManifestFile} IS NOT NULL AND ${sessions.captureArchiveFile} IS NOT NULL AND ${laps.captureChunkId} IS NOT NULL) OR (${sessions.captureLayoutVersion} = 3 AND ${laps.captureChunkId} IS NOT NULL AND EXISTS (SELECT 1 FROM live_capture_members m JOIN live_captures c ON c.capture_epoch = m.capture_epoch WHERE m.lap_id = ${laps.id} AND c.session_id = ${sessions.id} AND json_extract(m.descriptor, '$.id') = ${laps.captureChunkId}))`;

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
  const sourcePaths: string[] = [];
  for (const row of rows) {
    if (row.gameId !== "lmu" || knownProcessingByLapId?.has(row.id)) continue;
    const sourcePath = row.captureManifestFile ?? row.rawFile;
    if (sourcePath) sourcePaths.push(sourcePath);
  }
  const indexProcessing = await getLmuOpponentProcessingBySource(sourcePaths);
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
  const owned = personalLap;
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

type FreeRoamRunRow = { runMap?: string | null; runRouteId?: string | null; runSplitsMs?: string | null };

function resolveFreeRoamRun({ runMap, runRouteId, runSplitsMs }: FreeRoamRunRow) {
  const found = runMap != null && runRouteId != null ? findAcEvoFreeRoamRoute(runMap, runRouteId) : undefined;
  if (!found) return undefined;
  // Stored JSON written by insertTimeAttackRun.
  const checkpointsMs: (number | null)[] = JSON.parse(runSplitsMs!);
  const meta: FreeRoamRunMeta = { kind: found.kind, map: runMap!, routeId: runRouteId!, routeName: found.route.name, checkpointsMs };
  return { route: found.route, meta };
}

type LapIdentityScope = { trackId: string; carId: string };

function lapIdentityScopeFilters(gameId: GameId, carId?: string, trackId?: string) {
  return [
    eq(sessions.gameId, gameId),
    ...(carId == null ? [] : [eq(sessions.carId, carId)]),
    ...(trackId == null ? [] : [eq(sessions.trackId, trackId)]),
  ];
}

export function getLaps(gameId?: GameId, limit: number = 200, sessionId?: number): Promise<LapMeta[]> {
  return readLaps(gameId, limit, sessionId);
}

/** Fetch only scoped valid pace candidates before computing per-recording processing metadata. */
export function getPracticeReferenceLaps(gameId: GameId, scope: LapIdentityScope): Promise<LapMeta[]> {
  return readLaps(gameId, undefined, undefined, scope);
}

async function readLaps(gameId?: GameId, limit?: number, sessionId?: number, practiceScope?: LapIdentityScope): Promise<LapMeta[]> {
  const query = readDb.select({
    ...lapMetaSelection,
    // Keep borrowed laps as practice targets without counting them as personal bests.
    ownership: practiceScope ? sql<"mine" | "others">`CASE WHEN ${personalLap} THEN 'mine' ELSE 'others' END` : sessions.ownership,
    ...lapVersionSelection,
    runMap: timeAttackRuns.map,
    runRouteId: timeAttackRuns.routeId,
    runSplitsMs: timeAttackRuns.splitsMs,
    standaloneCaptureReady,
  })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .leftJoin(timeAttackRuns, eq(timeAttackRuns.lapId, laps.id))
    .orderBy(sessionId != null ? laps.lapNumber : desc(laps.id));

  if (!practiceScope) query.limit(sessionId != null ? 1_000_000 : limit ?? 200);
  const filters = sessionId != null
    ? [eq(sessions.gameId, gameId!), eq(laps.sessionId, sessionId)]
    : gameId ? lapIdentityScopeFilters(gameId, practiceScope?.carId, practiceScope?.trackId) : [];
  if (practiceScope) {
    filters.push(eq(laps.isValid, true), eq(laps.classification, "pace"), gt(laps.lapTime, 0), sql`COALESCE(${laps.experimentExcluded}, 0) = 0`);
  }
  const rows = await query.where(and(...filters)).all();

  return (await withLapProcessingMetadata(rows)).map(({ runMap, runRouteId, runSplitsMs, ...row }) => {
    const lap = toLapMeta(row);
    const run = resolveFreeRoamRun({ runMap, runRouteId, runSplitsMs });
    if (!run) return lap;
    // Route sectors run checkpoint to checkpoint, so time them from the splits like the route's Runs page.
    const sectorTimes = runSectorTimes(run.route, run.meta.checkpointsMs, Math.round(lap.lapTime * 1000));
    return { ...lap, freeRoamRun: run.meta, sectorTimes: sectorTimes.length ? sectorTimes : lap.sectorTimes };
  });
}

export async function getSessionLaps(gameId: GameId, sessionId: number): Promise<LapMeta[]> {
  return getLaps(gameId, 1_000_000, sessionId);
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
  const filters = [...lapIdentityScopeFilters(gameId, carId, trackId), personalLap];
  if (routeId != null) filters.push(sql`EXISTS (SELECT 1 FROM time_attack_runs tar WHERE tar.lap_id = ${laps.id} AND tar.route_id = ${routeId})`);

  const rows = await readDb
    .select({
      ...lapMetaSelection,
      standaloneCaptureReady,
    // fallow-ignore-next-line code-duplication -- Drizzle infers the row type from each select, so the shared joins stay in the query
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

export type LapMetadataRow = FreeRoamRunRow & {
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
  timingSource?: "native" | "derived-boundary" | null;
  sectorTimes: number[] | null;
  catalogVersion: string | null;
  catalogHash: string | null;
  catalogSchemaVersion: string | null;
  parserVersion: string | null;
  resolverVersion: string | null;
  derivationVersion: string | null;
  standaloneCaptureReady?: boolean | number | null;
  suspensionIdle?: SuspensionIdle | null;
};

export async function getLapMetadataRow(id: number): Promise<LapMetadataRow | undefined> {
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
    captureArchiveFile: sessions.captureArchiveFile, suspensionIdle: sessions.suspensionIdle,
    tuneId: laps.tuneId, tuneName: tunes.name, gameId: sessions.gameId,
    experimentId: laps.experimentId, experimentVersionId: laps.experimentVersionId,
    ownership: sessions.ownership, carSetup: laps.carSetup,
    timingSource: laps.timingSource, sectorTimes: laps.sectorTimes, ...lapVersionSelection,
    runMap: timeAttackRuns.map, runRouteId: timeAttackRuns.routeId, runSplitsMs: timeAttackRuns.splitsMs,
    standaloneCaptureReady,
  })
    .from(laps).innerJoin(sessions, eq(laps.sessionId, sessions.id)).leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .leftJoin(timeAttackRuns, eq(timeAttackRuns.lapId, laps.id))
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

type LapProcessingIdentity = LapIdentity & { processing: ProcessingMetadata };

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
): Promise<(LapMeta & { telemetry: TelemetryPacket[]; rawFile: string | null; source: "motec" | null; rawByteOffset: number | null; rawFrameCount: number | null; captureFormatVersion: number | null; suspensionIdle: SuspensionIdle | null }) | null> {
  const row = await getLapMetadataRow(id);
  if (!row) return null;
  const [projected] = knownProcessing
    ? [{ ...row, processing: knownProcessing }]
    : await withLapProcessingMetadata([row]);
  return { ...buildLapResult(projected!, []), invalidReason: row.invalidReason ?? undefined, rawFile: row.rawFile ?? null, source: row.source === "motec" ? "motec" : null, rawByteOffset: row.rawByteOffset, rawFrameCount: row.rawFrameCount, captureFormatVersion: row.captureFormatVersion, experimentId: row.experimentId, experimentVersionId: row.experimentVersionId, suspensionIdle: row.suspensionIdle ?? null };
}

type StoredLapRow = LapMetadataRow & { processing: ProcessingMetadata };
type LapBundle = Pick<Awaited<ReturnType<typeof resolveLapCaptureArtifact>>, "path" | "artifact" | "chunk" | "publicationIdentity">;
type DirectCapture = { rawFile: string; rawByteOffset: number; rawFrameCount: number };

/** True when the session's own recording holds the lap's frames. */
function hasDirectCapture<T extends Pick<LapMetadataRow, keyof DirectCapture>>(row: T): row is T & DirectCapture {
  return row.rawFile != null && !row.rawFile.endsWith("manifest.json") && row.rawByteOffset != null && (row.rawFrameCount ?? 0) > 0;
}

function parseBundleLap(row: Pick<LapMetadataRow, "gameId" | "carId" | "trackId">, { path, artifact, chunk }: LapBundle): Promise<TelemetryPacket[]> {
  return parseRawLapFrames(
    { rawFile: path, artifact, source: null, gameId: decodeGameId(row.gameId), carId: row.carId, trackId: row.trackId },
    chunk.ownedFrameByteOffset!, chunk.ownedFrameCount!,
  );
}

function emptyLapResult(row: StoredLapRow, parseError?: string): LapWithTelemetry {
  const reason = parseError || (row.captureLayoutVersion != null ? "Unable to resolve published capture bundle" : undefined);
  const result = buildLapResult(row, []);
  return reason ? { ...result, parseError: reason } : result;
}

function failedLapResult(row: StoredLapRow, err: unknown): LapWithTelemetry {
  return emptyLapResult(row, err instanceof Error ? err.message : String(err));
}

async function loadDirectLap(row: StoredLapRow): Promise<LapWithTelemetry> {
  if (!hasDirectCapture(row)) return buildLapResult(row, []);
  try {
    const telemetry = await parseRawLapFrames(
      { rawFile: row.rawFile, source: row.source === "motec" || row.source === "ibt" ? row.source : null, gameId: decodeGameId(row.gameId), carId: row.carId, trackId: row.trackId, captureFormatVersion: row.captureFormatVersion },
      row.rawByteOffset, row.rawFrameCount,
    );
    if (telemetry.length === 0) return emptyLapResult(row);
    cacheSet(row.id, telemetry);
    return buildLapResult(row, telemetry);
  } catch (err) {
    if (err instanceof LapParseError) console.error(`[DB] Lap ${row.id} parse failed (${err.details.reason}): ${err.message}`, err.details);
    else console.error(`[DB] Failed to parse raw frames for lap ${row.id}:`, err);
    return failedLapResult(row, err);
  }
}

type BundleLapRow = Pick<LapMetadataRow, "id" | "sessionId" | "gameId" | "carId" | "trackId" | "captureManifestFile" | "captureChunkId" | "captureLayoutVersion" | "captureArchiveFile">;

async function resolveLapBundle(row: BundleLapRow): Promise<LapBundle | null> {
  if (row.captureLayoutVersion !== 3) return resolveLapCaptureArtifact(row.captureManifestFile!, row.captureChunkId!, row.id, row);
  const live = await getLiveLapCaptureSnapshot(row.sessionId, row.id);
  return live && resolveLiveLapCaptureArtifact(live.archivePath, live.snapshot);
}

/** Player data only: an LMU recording keeps its opponents in the opponent index. */
async function readBundleTelemetry(row: BundleLapRow, cacheTelemetry: boolean): Promise<TelemetryPacket[]> {
  const bundle = await resolveLapBundle(row);
  if (!bundle) return [];
  const cached = cacheGet(row.id, bundle.publicationIdentity);
  if (cached) return cached;
  const telemetry = await parseBundleLap(row, bundle);
  if (cacheTelemetry && telemetry.length > 0) cacheSet(row.id, telemetry, bundle.publicationIdentity);
  return telemetry;
}

async function loadBundleLap(row: StoredLapRow): Promise<LapWithTelemetry> {
  try {
    const telemetry = await readBundleTelemetry(row, true);
    return telemetry.length > 0 ? buildLapResult(row, telemetry) : emptyLapResult(row);
  } catch (err) {
    return failedLapResult(row, err);
  }
}

function bundleReferenceError(row: StoredLapRow): string | null {
  if (row.captureLayoutVersion !== 1 && row.captureLayoutVersion !== 2) return `Unsupported capture layout version: ${row.captureLayoutVersion}`;
  const isComplete = row.captureManifestFile && (row.captureLayoutVersion === 1 || row.captureArchiveFile);
  return isComplete ? null : "Incomplete capture bundle references";
}

async function loadPublishedLap(row: StoredLapRow): Promise<LapWithTelemetry> {
  const referenceError = bundleReferenceError(row);
  if (referenceError) return emptyLapResult(row, referenceError);
  if (!row.captureChunkId) return buildLapResult(row, []);
  return loadBundleLap(row);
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
  if (row.captureLayoutVersion == null) return cached ? buildLapResult(row, cached) : loadDirectLap(row);
  return row.captureLayoutVersion === 3 ? loadBundleLap(row) : loadPublishedLap(row);
}

type LapResultRow = FreeRoamRunRow & {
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
  timingSource?: "native" | "derived-boundary" | null;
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

function lapSourceDetails(row: LapResultRow): Pick<LapMeta, "sourceAuthorDisplayName" | "recordedAt" | "totalTimeMs" | "sectorTimesMs" | "sourceAuthorUserId" | "ownership" | "source"> {
  return {
    sourceAuthorDisplayName: row.sourceAuthorDisplayName ?? null,
    recordedAt: row.recordedAt ?? null,
    totalTimeMs: row.totalTimeMs ?? null,
    sectorTimesMs: row.sectorTimesMs ?? null,
    sourceAuthorUserId: row.sourceAuthorUserId ?? null,
    ownership: row.ownership === "others" ? "others" : "mine",
    source: (row.source as "motec" | "cloud-import" | null) ?? null,
  };
}

export function buildLapResult(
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
    ...lapSourceDetails(row),
    tuneId: row.tuneId ?? undefined,
    tuneName: row.tuneName ?? undefined,
    gameId: decodeGameId(row.gameId),
    carSetup: row.carSetup ?? undefined,
    sectorTimes: row.sectorTimes ?? undefined,
    timingSource: row.timingSource ?? null,
    catalogVersion: row.catalogVersion ?? undefined,
    catalogHash: row.catalogHash ?? undefined,
    catalogSchemaVersion: row.catalogSchemaVersion ?? undefined,
    parserVersion: row.parserVersion ?? undefined,
    resolverVersion: row.resolverVersion ?? undefined,
    derivationVersion: row.derivationVersion ?? undefined,
    freeRoamRun: resolveFreeRoamRun(row)?.meta,
    telemetry,
  };
}

async function readLapBatchRows(ids: number[], processingByLapId?: ReadonlyMap<number, ProcessingMetadata>) {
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
      timingSource: laps.timingSource,
      sectorTimes: laps.sectorTimes,
      sectorTimesMs: laps.sectorTimesMs,
      ...lapVersionSelection,
      standaloneCaptureReady,
    })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .where(inArray(laps.id, ids))
    .all();
  return withLapProcessingMetadata(queryRows, processingByLapId);
}

type LapBatchRow = Awaited<ReturnType<typeof readLapBatchRows>>[number];
type DecodedLaps = Map<number, TelemetryPacket[]>;
interface SessionDecodeGroup {
  source: SessionCaptureSource;
  metas: ({ id: number } & Pick<DirectCapture, "rawByteOffset" | "rawFrameCount">)[];
}

function hasBundleReferences(row: LapBatchRow): boolean {
  if (row.captureLayoutVersion === 3) return true;
  return (row.captureLayoutVersion === 1 || row.captureLayoutVersion === 2) && Boolean(row.captureManifestFile) && Boolean(row.captureChunkId);
}

/** Empty when the bundle cannot be read, which leaves the lap to the per-lap fallback. */
async function loadBundleTelemetry(row: LapBatchRow, cacheTelemetry: boolean): Promise<TelemetryPacket[]> {
  if (!hasBundleReferences(row)) return [];
  const isLive = row.captureLayoutVersion === 3;
  try {
    return await readBundleTelemetry(row, cacheTelemetry);
  } catch (err) {
    console.error(`[DB] ${isLive ? "Live bundle" : "Bundle"} decode failed for lap ${row.id}:`, err);
    return [];
  }
}

function addToSessionGroup(bySession: Map<string, SessionDecodeGroup>, row: LapBatchRow & DirectCapture): void {
  let group = bySession.get(row.rawFile);
  if (!group) {
    group = {
      source: { rawFile: row.rawFile, source: row.source, gameId: decodeGameId(row.gameId), carId: row.carId, trackId: row.trackId, captureFormatVersion: row.captureFormatVersion },
      metas: [],
    };
    bySession.set(row.rawFile, group);
  }
  group.metas.push({ id: row.id, rawByteOffset: row.rawByteOffset, rawFrameCount: row.rawFrameCount });
}

async function parseSessionGroup({ source, metas }: SessionDecodeGroup): Promise<DecodedLaps> {
  try {
    return await parseSessionLapsBatched(source, metas);
  } catch (err) {
    console.error(`[DB] Batch decode failed for ${source.rawFile}, falling back per-lap:`, err);
    return new Map();
  }
}

async function cacheSessionGroup(group: SessionDecodeGroup): Promise<void> {
  for (const [lapId, telemetry] of await parseSessionGroup(group)) cacheSet(lapId, telemetry);
}

async function decodeSessionGroup(group: SessionDecodeGroup, decoded: DecodedLaps, cacheTelemetry: boolean): Promise<void> {
  if (!cacheTelemetry) {
    for (const [lapId, telemetry] of await parseSessionGroup(group)) decoded.set(lapId, telemetry);
    return;
  }
  // Concurrent review queries (line spread + aligned telemetry) often request
  // same raw session/lap set. Share decode promise to avoid duplicate BIN work.
  const key = `${group.source.rawFile}:${group.metas.map((meta) => meta.id).sort((a, b) => a - b).join(",")}`;
  const existing = inFlightSessionDecodes.get(key);
  if (existing) await existing;
  else {
    const decode = cacheSessionGroup(group);
    inFlightSessionDecodes.set(key, decode);
    await decode;
    inFlightSessionDecodes.delete(key);
  }
  for (const meta of group.metas) {
    const telemetry = cacheGet(meta.id);
    if (telemetry) decoded.set(meta.id, telemetry);
  }
}

async function decodeSessionGroups(groups: readonly SessionDecodeGroup[], decoded: DecodedLaps, cacheTelemetry: boolean, inParallel: boolean): Promise<void> {
  if (inParallel) await Promise.all(groups.map((group) => decodeSessionGroup(group, decoded, cacheTelemetry)));
  else for (const group of groups) await decodeSessionGroup(group, decoded, cacheTelemetry);
}

/** Decodes what it can in one pass per recording; laps missing from the result need the per-lap fallback. */
async function decodeLapBatch(rows: readonly LapBatchRow[], cacheTelemetry: boolean, inParallel: boolean): Promise<DecodedLaps> {
  const decoded: DecodedLaps = new Map();
  const bySession = new Map<string, SessionDecodeGroup>();
  for (const row of rows) {
    if (row.captureLayoutVersion != null) {
      const telemetry = await loadBundleTelemetry(row, cacheTelemetry);
      if (telemetry.length > 0) decoded.set(row.id, telemetry);
      continue;
    }
    if (!hasDirectCapture(row)) {
      decoded.set(row.id, []);
      continue;
    }
    const cached = cacheGet(row.id);
    if (cached) decoded.set(row.id, cached);
    else if (row.rawFile) addToSessionGroup(bySession, row);
  }
  await decodeSessionGroups([...bySession.values()], decoded, cacheTelemetry, inParallel);
  return decoded;
}

async function loadFallbacksInParallel(ids: number[], rowById: ReadonlyMap<number, LapBatchRow>, decoded: DecodedLaps): Promise<Map<number, LapWithTelemetry | null>> {
  const fallbackIds = ids.filter((id) => rowById.has(id) && !decoded.has(id));
  const fallbacks = await Promise.all(fallbackIds.map((id) => getLapById(id, rowById.get(id)!.processing)));
  return new Map(fallbackIds.map((id, index) => [id, fallbacks[index]!]));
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
  const rows = await readLapBatchRows(ids, options.processingByLapId);
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const inParallel = options.parallelSessionDecodes ?? false;
  const decoded = await decodeLapBatch(rows, cacheTelemetry, inParallel);

  // Assemble in requested order; fall back to getLapById for anything the batch
  // pass didn't resolve (unaligned offset, batch error, or a bad lap).
  const parallelFallbacks = inParallel ? await loadFallbacksInParallel(ids, rowById, decoded) : null;
  const results: LapWithTelemetry[] = [];
  for (const id of ids) {
    const row = rowById.get(id);
    if (!row) continue;
    const telemetry = decoded.get(id);
    const lap = telemetry
      ? buildLapResult(row, telemetry)
      : parallelFallbacks ? parallelFallbacks.get(id) : await getLapById(id, row.processing);
    if (lap) results.push(lap);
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
    timingSource: laps.timingSource,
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
    ...lapVersionSelection,
  })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id));

  const rows = ids && ids.length > 0 ? await base.where(inArray(laps.id, ids)).all() : await base.all();
  return rows.map((row) => ({ ...row, gameId: decodeGameId(row.gameId) }));
}


// ---------------------------------------------------------------------------
// Driver profiles (cached summary snapshots)
// ---------------------------------------------------------------------------
