import { and, asc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { localizeInsightSpeeds } from "@raceiq/analysis-core/racing/analysis/laps/insights/driving-core";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { db, readDb } from "@raceiq/db"
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { lapMetrics, laps, sessions } from "@raceiq/db/schema";
import { isGamePackReady } from "@raceiq/shared/platform/runtime/asset-packs";
import { trackSegmentsRevision } from "@raceiq/shared/racing/tracks/storage/meta";
import { getLapById, getLapMetaForProfileScope, getLapsByIds, type LapWithTelemetry } from "../db/lap-read-queries";
import { loadGeneratedRacingLineReference, resolveLapSegments, STATIC_LAP_ANALYSIS_VERSION } from "./insights";
import {
  computeLapMetrics,
  scanRecordedLap,
  LAP_METRICS_ALGO_VERSION,
  type LapMetrics,
  type SegmentStat,
} from "./metrics";

interface MetricsRow {
  lapId: number;
  algoVersion: number;
  insightVersion: number;
  insights: string;
  unavailableDetectors: string | null;
  segmentStats: string;
  computedAt: string;
}

function rowInsights(row: MetricsRow): LapInsight[] | null {
  if (row.insightVersion !== STATIC_LAP_ANALYSIS_VERSION) return null;
  try {
    const parsed = JSON.parse(row.insights) as unknown;
    return Array.isArray(parsed) ? localizeInsightSpeeds(parsed as LapInsight[], loadSettings().unit) : null;
  } catch {
    return null;
  }
}

function parseScan(row: Pick<MetricsRow, "insights" | "unavailableDetectors">): ReturnType<typeof scanRecordedLap> | null {
  try {
    const insights: unknown = JSON.parse(row.insights);
    const unavailableDetectors: unknown = row.unavailableDetectors && JSON.parse(row.unavailableDetectors);
    if (!Array.isArray(insights) || !Array.isArray(unavailableDetectors) || !unavailableDetectors.every(id => typeof id === "string")) return null;
    return { insights: insights as LapInsight[], unavailableDetectors };
  } catch {
    return null;
  }
}

function rowScan(row: MetricsRow): ReturnType<typeof scanRecordedLap> | null {
  const insights = rowInsights(row);
  const scan = insights && parseScan(row);
  return scan ? { ...scan, insights } : null;
}

function rowToMetrics(row: MetricsRow): LapMetrics | null {
  if (row.algoVersion !== LAP_METRICS_ALGO_VERSION) return null;
  const scan = rowScan(row);
  if (!scan) return null;
  try {
    const segmentStats = JSON.parse(row.segmentStats) as unknown;
    if (!Array.isArray(segmentStats)) return null;
    return {
      lapId: row.lapId,
      algoVersion: row.algoVersion,
      insightVersion: row.insightVersion,
      ...scan,
      segmentStats: segmentStats as SegmentStat[],
      computedAt: row.computedAt,
    };
  } catch {
    return null;
  }
}

async function persist(metrics: LapMetrics, isCurrent: () => boolean = () => true): Promise<void> {
  await withDatabaseWrite(async () => isCurrent() && lapMetricsWrite(metrics).run());
}

/** Statement that saves the metrics of a lap, for callers that write them with other rows. */
export function lapMetricsWrite(metrics: LapMetrics) {
  const insights = JSON.stringify(metrics.insights);
  const unavailableDetectors = JSON.stringify(metrics.unavailableDetectors);
  const segmentStats = JSON.stringify(metrics.segmentStats);
  return db
    .insert(lapMetrics)
    .values({
      lapId: metrics.lapId,
      algoVersion: metrics.algoVersion,
      insightVersion: metrics.insightVersion,
      insights,
      unavailableDetectors,
      segmentStats,
      computedAt: metrics.computedAt,
    })
    .onConflictDoUpdate({
      target: lapMetrics.lapId,
      set: {
        algoVersion: metrics.algoVersion,
        insightVersion: metrics.insightVersion,
        insights,
        unavailableDetectors,
        segmentStats,
        computedAt: metrics.computedAt,
      },
    });
}

async function persistInsights(lapId: number, scan: ReturnType<typeof scanRecordedLap>, isCurrent: () => boolean = () => true): Promise<void> {
  await withDatabaseWrite(async () => isCurrent() && db.update(lapMetrics).set({
    insightVersion: STATIC_LAP_ANALYSIS_VERSION,
    insights: JSON.stringify(scan.insights),
    unavailableDetectors: JSON.stringify(scan.unavailableDetectors),
    computedAt: new Date().toISOString(),
  }).where(eq(lapMetrics.lapId, lapId)).run());
}

type AnalyzedLap = Pick<LapWithTelemetry, "id" | "gameId" | "trackId" | "carId" | "telemetry">;

async function scanLap(lap: AnalyzedLap): Promise<ReturnType<typeof scanRecordedLap>> {
  return scanRecordedLap(lap.telemetry, lap.gameId, lap.trackId, await loadGeneratedRacingLineReference(lap.gameId, lap.trackId, lap.carId));
}

function measureLap(lap: AnalyzedLap, scan?: ReturnType<typeof scanRecordedLap>): LapMetrics {
  return computeLapMetrics(lap.id, lap.telemetry, lap.gameId, lap.trackId, resolveLapSegments(lap.gameId, lap.trackId), scan);
}

function localizeMetrics(metrics: LapMetrics): LapMetrics {
  return { ...metrics, insights: localizeInsightSpeeds(metrics.insights, loadSettings().unit) };
}

/** Works out everything the metrics table stores about a decoded lap. */
export async function computeStoredLapMetrics(lap: AnalyzedLap): Promise<LapMetrics> {
  return localizeMetrics(measureLap(lap, await scanLap(lap)));
}

/** Detector output for one lap in stored units; `metrics` is set only when a full row was requested. */
export interface LapAnalysis {
  scan: ReturnType<typeof scanRecordedLap>;
  metrics: LapMetrics | null;
}

/** Analyze a decoded lap without reading or writing its stored metrics, so it can run off the main thread. */
export async function analyzeLap(lap: LapWithTelemetry, includeMetrics: boolean): Promise<LapAnalysis> {
  const scan = await scanLap(lap);
  return { scan, metrics: includeMetrics ? measureLap(lap, scan) : null };
}

/**
 * Serialize reads and writes for each lap; an explicit rerun must not lose to an older computation.
 * All laps join their queues in one synchronous step, so overlapping groups cannot deadlock.
 */
const lapWork = new Map<number, Promise<void>>();

function withLapWork<T>(lapIds: readonly number[], work: () => Promise<T>): Promise<T> {
  const previous = lapIds.flatMap((lapId) => lapWork.get(lapId) ?? []);
  const result = previous.length > 0 ? Promise.all(previous).then(work) : work();
  const settled = result.then(() => {}, () => {});
  for (const lapId of lapIds) lapWork.set(lapId, settled);
  void settled.then(() => {
    for (const lapId of lapIds) if (lapWork.get(lapId) === settled) lapWork.delete(lapId);
  });
  return result;
}

/** Laps whose game has its current track files. Results for other laps lack track data, so they are returned but not stored. */
async function lapsWithTrackFiles(lapIds: readonly number[]): Promise<Set<number>> {
  const rows = await readDb.select({ lapId: laps.id, gameId: sessions.gameId })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(inArray(laps.id, [...lapIds]))
    .all();
  return new Set(rows.filter(({ gameId }) => isGamePackReady(gameId)).map(({ lapId }) => lapId));
}

async function computeMissingMetrics(lapId: number, existing?: MetricsRow): Promise<LapMetrics | null> {
  const lap = await getLapById(lapId);
  if (!lap || lap.telemetry.length === 0 || !lap.gameId) return null;
  const storable = isGamePackReady(lap.gameId);
  const metrics = localizeMetrics(measureLap(lap, (existing && rowScan(existing)) ?? undefined));
  if (storable) await persist(metrics);
  return metrics;
}

export function getOrComputeLapMetrics(lapId: number): Promise<LapMetrics | null> {
  return withLapWork([lapId], async () => {
    const existing = await readDb.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get();
    const hit = existing ? rowToMetrics(existing) : null;
    return hit ?? computeMissingMetrics(lapId, existing);
  });
}

export function getOrComputeLapInsights(lapId: number): Promise<LapInsight[] | null> {
  return withLapWork([lapId], async () => {
    const existing = await readDb.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get();
    const hit = existing ? rowInsights(existing) : null;
    return hit ?? (await rerunLapInsights(lapId, existing))?.insights ?? null;
  });
}

async function rerunLapInsights(lapId: number, existing?: MetricsRow): Promise<LapMetrics | null> {
  const row = existing ?? await readDb.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get();
  const lap = await getLapById(lapId);
  if (!lap || lap.telemetry.length === 0 || !lap.gameId) return null;
  const storable = isGamePackReady(lap.gameId);
  const scan = await scanLap(lap);
  if (row) {
    if (storable) await persistInsights(lapId, scan);
    const refreshed = { ...row, insightVersion: STATIC_LAP_ANALYSIS_VERSION, insights: JSON.stringify(scan.insights), unavailableDetectors: JSON.stringify(scan.unavailableDetectors), computedAt: new Date().toISOString() };
    const hit = rowToMetrics(refreshed);
    if (hit) return hit;
  }
  const metrics = localizeMetrics(measureLap(lap, scan));
  if (storable) await persist(metrics);
  return metrics;
}

export function recomputeLapInsights(lapId: number): Promise<LapInsight[] | null> {
  return withLapWork([lapId], async () => (await rerunLapInsights(lapId))?.insights ?? null);
}

let insightInvalidations = 0;

/** Marks stored insights stale for every lap of a key so the next read recomputes them against the current generated line. */
export async function invalidateLapInsights(gameId: GameId, trackId: string, carId: string): Promise<void> {
  insightInvalidations++;
  const ids = (await getLapMetaForProfileScope(gameId, carId, trackId)).map((lap) => lap.id);
  if (ids.length === 0) return;
  await withDatabaseWrite(() => db.update(lapMetrics).set({ insightVersion: 0 }).where(inArray(lapMetrics.lapId, ids)).run());
}

export async function getOrComputeLapMetricsBatch(lapIds: number[]): Promise<Map<number, LapMetrics>> {
  const output = new Map<number, LapMetrics>();
  if (lapIds.length === 0) return output;

  const ids = [...new Set(lapIds)];
  await Promise.all(ids.map((id) => lapWork.get(id)));
  const rows = await readDb.select().from(lapMetrics).where(inArray(lapMetrics.lapId, ids)).all();
  for (const row of rows) {
    const hit = rowToMetrics(row);
    if (hit) output.set(hit.lapId, hit);
  }

  const missing = ids.filter((id) => !output.has(id));
  if (missing.length === 0) return output;

  const loaded = await getLapsByIds(missing);
  for (const lap of loaded) {
    if (lap.telemetry.length === 0 || !lap.gameId) continue;
    const metrics = await withLapWork([lap.id], async () => {
      const current = await readDb.select().from(lapMetrics).where(eq(lapMetrics.lapId, lap.id)).get();
      const hit = current ? rowToMetrics(current) : null;
      if (hit) return hit;
      const storable = isGamePackReady(lap.gameId);
      const computed = localizeMetrics(measureLap(lap, (current && rowScan(current)) ?? undefined));
      if (storable) await persist(computed);
      return computed;
    });
    output.set(lap.id, metrics);
  }
  return output;
}

/** Read current-version insights without decoding telemetry or running detectors. */
export async function getCachedLapInsightsBatch(lapIds: number[]): Promise<Map<number, LapInsight[]>> {
  const output = new Map<number, LapInsight[]>();
  if (lapIds.length === 0) return output;
  const ids = [...new Set(lapIds)];
  const rows = await readDb.select().from(lapMetrics).where(inArray(lapMetrics.lapId, ids)).all();
  for (const row of rows) {
    const hit = rowInsights(row);
    if (hit) output.set(row.lapId, hit);
  }
  return output;
}

const CACHED_SCAN_BATCH = 500;

/**
 * Current-version cached findings with their unavailable detectors, never
 * computing. Insight detail text is left in stored units.
 */
export async function getCachedLapScansBatch(lapIds: readonly number[]): Promise<Map<number, ReturnType<typeof scanRecordedLap>>> {
  const output = new Map<number, ReturnType<typeof scanRecordedLap>>();
  const ids = [...new Set(lapIds)];
  for (let start = 0; start < ids.length; start += CACHED_SCAN_BATCH) {
    const rows = await readDb.select({ lapId: lapMetrics.lapId, insights: lapMetrics.insights, unavailableDetectors: lapMetrics.unavailableDetectors })
      .from(lapMetrics)
      .where(and(inArray(lapMetrics.lapId, ids.slice(start, start + CACHED_SCAN_BATCH)), eq(lapMetrics.insightVersion, STATIC_LAP_ANALYSIS_VERSION)))
      .all();
    for (const row of rows) {
      const scan = parseScan(row);
      if (scan) output.set(row.lapId, scan);
    }
  }
  return output;
}

interface LapAnalysisRequest {
  lapId: number;
  /** True when the lap has no stored row, so the full metrics must be computed with the scan. */
  includeMetrics: boolean;
}

/**
 * Current insights for a group of laps, calling `analyze` once with the laps that have no current row.
 * Concurrent callers for the same lap share the first caller's stored result.
 * Laps `analyze` leaves out are absent from the output.
 * Results are returned but not stored when the generated line or track segments changed during `analyze`, or when the game has no current
 * track files, so the next read recomputes them.
 */
export function getOrAnalyzeLapInsights(
  lapIds: readonly number[],
  analyze: (requests: LapAnalysisRequest[]) => Promise<ReadonlyMap<number, LapAnalysis>>,
): Promise<Map<number, LapInsight[]>> {
  const ids = [...new Set(lapIds)];
  return withLapWork(ids, async () => {
    const output = new Map<number, LapInsight[]>();
    const rows = await readDb.select().from(lapMetrics).where(inArray(lapMetrics.lapId, ids)).all();
    const stored = new Set(rows.map((row) => row.lapId));
    for (const row of rows) {
      const hit = rowInsights(row);
      if (hit) output.set(row.lapId, hit);
    }
    const missing = ids.filter((id) => !output.has(id));
    if (missing.length === 0) return output;
    const storable = await lapsWithTrackFiles(missing);
    const invalidations = insightInvalidations;
    const segments = trackSegmentsRevision();
    const isCurrent = () => invalidations === insightInvalidations && segments === trackSegmentsRevision();
    for (const [lapId, { scan, metrics }] of await analyze(missing.map((lapId) => ({ lapId, includeMetrics: !stored.has(lapId) })))) {
      if (storable.has(lapId)) {
        if (metrics) await persist(localizeMetrics(metrics), isCurrent);
        else await persistInsights(lapId, scan, isCurrent);
      }
      output.set(lapId, localizeInsightSpeeds(scan.insights, loadSettings().unit));
    }
    return output;
  });
}

interface LapInsightBackfillReport {
  version: number;
  processed: number;
  recomputed: number;
  skipped: number;
  errors: number;
  nextAfterLapId: number | null;
}

export async function backfillLapInsights(options: {
  limit: number;
  afterLapId?: number;
  force?: boolean;
  gameId?: GameId;
  since?: string;
}): Promise<LapInsightBackfillReport> {
  const limit = Math.max(1, Math.min(500, Math.trunc(options.limit)));
  const afterLapId = options.afterLapId ?? 0;
  const stale = or(isNull(lapMetrics.lapId), ne(lapMetrics.insightVersion, STATIC_LAP_ANALYSIS_VERSION));
  const candidates = await readDb.select({ lapId: laps.id, gameId: sessions.gameId })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(lapMetrics, eq(lapMetrics.lapId, laps.id))
    .where(and(
      gt(laps.id, afterLapId),
      options.force ? undefined : stale,
      options.gameId ? eq(sessions.gameId, options.gameId) : undefined,
      options.since ? sql`julianday(${laps.createdAt}) >= julianday(${options.since})` : undefined,
    ))
    .orderBy(asc(laps.id))
    .limit(limit)
    .all();

  let recomputed = 0;
  let skipped = 0;
  let errors = 0;
  for (const candidate of candidates) {
    if (!isGamePackReady(candidate.gameId)) {
      skipped++;
      continue;
    }
    try {
      const insights = options.force
        ? await recomputeLapInsights(candidate.lapId)
        : await getOrComputeLapInsights(candidate.lapId);
      if (insights) recomputed++;
      else skipped++;
    } catch {
      errors++;
    }
  }
  return {
    version: STATIC_LAP_ANALYSIS_VERSION,
    processed: candidates.length,
    recomputed,
    skipped,
    errors,
    nextAfterLapId: candidates.at(-1)?.lapId ?? null,
  };
}
