import { and, asc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { localizeInsightSpeeds } from "@raceiq/analysis-core/racing/analysis/laps/insights/driving-core";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { db, readDb } from "@raceiq/db"
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { lapMetrics, laps, sessions } from "@raceiq/db/schema";
import { getLapById, getLapMetaForProfileScope, getLapsByIds } from "../db/lap-read-queries";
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

async function persist(metrics: LapMetrics): Promise<void> {
  const insights = JSON.stringify(metrics.insights);
  const unavailableDetectors = JSON.stringify(metrics.unavailableDetectors);
  const segmentStats = JSON.stringify(metrics.segmentStats);
  await withDatabaseWrite(() => db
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
    }).run());
}

async function persistInsights(lapId: number, scan: ReturnType<typeof scanRecordedLap>): Promise<void> {
  await withDatabaseWrite(() => db.update(lapMetrics).set({
    insightVersion: STATIC_LAP_ANALYSIS_VERSION,
    insights: JSON.stringify(scan.insights),
    unavailableDetectors: JSON.stringify(scan.unavailableDetectors),
    computedAt: new Date().toISOString(),
  }).where(eq(lapMetrics.lapId, lapId)).run());
}

function computeForLap(lap: NonNullable<Awaited<ReturnType<typeof getLapById>>>, scan?: ReturnType<typeof scanRecordedLap>): LapMetrics {
  const segments = resolveLapSegments(lap.gameId as GameId, lap.trackId);
  const metrics = computeLapMetrics(
    lap.id,
    lap.telemetry,
    lap.gameId as GameId,
    lap.trackId,
    segments,
    scan,
  );
  return { ...metrics, insights: localizeInsightSpeeds(metrics.insights, loadSettings().unit) };
}

/** Serialize reads and writes for each lap; an explicit rerun must not lose to an older computation. */
const lapWork = new Map<number, Promise<void>>();

function withLapWork<T>(lapId: number, work: () => Promise<T>): Promise<T> {
  const previous = lapWork.get(lapId);
  const result = previous ? previous.then(work, work) : work();
  const settled = result.then(() => {}, () => {});
  lapWork.set(lapId, settled);
  void settled.then(() => {
    if (lapWork.get(lapId) === settled) lapWork.delete(lapId);
  });
  return result;
}

async function computeMissingMetrics(lapId: number, existing?: MetricsRow): Promise<LapMetrics | null> {
  const lap = await getLapById(lapId);
  if (!lap || lap.telemetry.length === 0 || !lap.gameId) return null;
  const metrics = computeForLap(lap, (existing && rowScan(existing)) ?? undefined);
  await persist(metrics);
  return metrics;
}

export function getOrComputeLapMetrics(lapId: number): Promise<LapMetrics | null> {
  return withLapWork(lapId, async () => {
    const existing = await readDb.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get();
    const hit = existing ? rowToMetrics(existing) : null;
    return hit ?? computeMissingMetrics(lapId, existing);
  });
}

export function getOrComputeLapInsights(lapId: number): Promise<LapInsight[] | null> {
  return withLapWork(lapId, async () => {
    const existing = await readDb.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get();
    const hit = existing ? rowInsights(existing) : null;
    return hit ?? (await rerunLapInsights(lapId, existing))?.insights ?? null;
  });
}

async function rerunLapInsights(lapId: number, existing?: MetricsRow): Promise<LapMetrics | null> {
  const row = existing ?? await readDb.select().from(lapMetrics).where(eq(lapMetrics.lapId, lapId)).get();
  const lap = await getLapById(lapId);
  if (!lap || lap.telemetry.length === 0 || !lap.gameId) return null;
  const gameId = lap.gameId as GameId;
  const scan = scanRecordedLap(lap.telemetry, gameId, lap.trackId, await loadGeneratedRacingLineReference(gameId, lap.trackId, lap.carId));
  if (row) {
    await persistInsights(lapId, scan);
    const refreshed = { ...row, insightVersion: STATIC_LAP_ANALYSIS_VERSION, insights: JSON.stringify(scan.insights), unavailableDetectors: JSON.stringify(scan.unavailableDetectors), computedAt: new Date().toISOString() };
    const hit = rowToMetrics(refreshed);
    if (hit) return hit;
  }
  const metrics = computeForLap(lap, scan);
  await persist(metrics);
  return metrics;
}

export function recomputeLapInsights(lapId: number): Promise<LapInsight[] | null> {
  return withLapWork(lapId, async () => (await rerunLapInsights(lapId))?.insights ?? null);
}

/** Marks stored insights stale for every lap of a key so the next read recomputes them against the current generated line. */
export async function invalidateLapInsights(gameId: GameId, trackId: string, carId: string): Promise<void> {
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
    const metrics = await withLapWork(lap.id, async () => {
      const current = await readDb.select().from(lapMetrics).where(eq(lapMetrics.lapId, lap.id)).get();
      const hit = current ? rowToMetrics(current) : null;
      if (hit) return hit;
      const computed = computeForLap(lap, (current && rowScan(current)) ?? undefined);
      await persist(computed);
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

export async function getOrComputeLapInsightsBatch(lapIds: number[]): Promise<Map<number, LapInsight[]>> {
  const output = new Map<number, LapInsight[]>();
  if (lapIds.length === 0) return output;

  const ids = [...new Set(lapIds)];
  await Promise.all(ids.map((id) => lapWork.get(id)));
  const rows = await readDb.select().from(lapMetrics).where(inArray(lapMetrics.lapId, ids)).all();
  for (const row of rows) {
    const hit = rowInsights(row);
    if (hit) output.set(row.lapId, hit);
  }

  const missing = ids.filter((id) => !output.has(id));
  const loaded = await getLapsByIds(missing);
  for (const lap of loaded) {
    if (lap.telemetry.length === 0 || !lap.gameId) continue;
    const insights = await withLapWork(lap.id, async () => {
      const current = await readDb.select().from(lapMetrics).where(eq(lapMetrics.lapId, lap.id)).get();
      const hit = current ? rowInsights(current) : null;
      if (hit) return hit;
      const gameId = lap.gameId as GameId;
      const scan = scanRecordedLap(lap.telemetry, gameId, lap.trackId, await loadGeneratedRacingLineReference(gameId, lap.trackId, lap.carId));
      if (current) await persistInsights(lap.id, scan);
      else await persist(computeForLap(lap, scan));
      return localizeInsightSpeeds(scan.insights, loadSettings().unit);
    });
    output.set(lap.id, insights);
  }
  return output;
}

export interface LapInsightBackfillReport {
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
  const candidates = await readDb.select({ lapId: laps.id })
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
