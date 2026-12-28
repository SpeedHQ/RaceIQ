import { eq, and, sql } from "drizzle-orm";
import { db, readDb } from "./index"
import { lapAnalyses, compareAnalyses } from "./schema";
import { withDatabaseWrite } from "./write-coordination";
import type { AnalysisStaleReason } from "@raceiq/shared/racing/laps/lap-reprocess";

interface AnalysisRow {
  staleReason: AnalysisStaleReason | null;
  analysis: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  model: string;
}

/**
 * Get cached AI analysis for a lap. Returns analysis + usage stats or null.
 */

export interface AnalysisUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  model: string;
}

/**
 * Save or replace AI analysis for a lap.
 */

export async function getAnalysis(lapId: number): Promise<AnalysisRow | null> {
  const row = await readDb.select({
    analysis: lapAnalyses.analysis,
    inputTokens: lapAnalyses.inputTokens,
    outputTokens: lapAnalyses.outputTokens,
    costUsd: lapAnalyses.costUsd,
    durationMs: lapAnalyses.durationMs,
    model: lapAnalyses.model,
    staleReason: lapAnalyses.staleReason,
  })
    .from(lapAnalyses)
    .where(eq(lapAnalyses.lapId, lapId))
    .get();
  return row ? { ...row, staleReason: row.staleReason as AnalysisStaleReason | null } : null;
}


function analysisValues(analysis: string, usage: AnalysisUsage) {
  return {
    analysis,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: usage.costUsd,
    durationMs: usage.durationMs,
    model: usage.model,
    staleReason: null,
    createdAt: sql`(datetime('now'))`,
  };
}

export async function saveAnalysis(lapId: number, analysis: string, usage: AnalysisUsage): Promise<void> {
  const existing = await readDb.select({ id: lapAnalyses.id })
    .from(lapAnalyses)
    .where(eq(lapAnalyses.lapId, lapId))
    .get();

  const values = analysisValues(analysis, usage);

  if (existing) {
    await withDatabaseWrite(() => db.update(lapAnalyses)
      .set(values)
      .where(eq(lapAnalyses.lapId, lapId))
      .run());
  } else {
    await withDatabaseWrite(() => db.insert(lapAnalyses)
      .values({ lapId, ...values })
      .run());
  }
}

/**
 * Delete cached AI analysis for a lap.
 */

export async function deleteAnalysis(lapId: number): Promise<void> {
  await withDatabaseWrite(() => db.delete(lapAnalyses).where(eq(lapAnalyses.lapId, lapId)).run());
}

/**
 * Look up a cached compare-analysis for a lap pair.
 * The pair key is canonical (min, max); "inputs" analyses are direction-specific,
 * so their kind records whether the arguments arrived in (min, max) order.
 */

interface CompareCacheKey {
  lapAId: number;
  lapBId: number;
  kind: string;
}

function compareCacheKey(idA: number, idB: number, kind: string): CompareCacheKey {
  return {
    lapAId: Math.min(idA, idB),
    lapBId: Math.max(idA, idB),
    kind: kind === "inputs" ? `inputs-evidence-v3-${idA < idB ? "forward" : "reverse"}` : kind,
  };
}

function matchesCompareKey(key: CompareCacheKey) {
  return and(
    eq(compareAnalyses.lapAId, key.lapAId),
    eq(compareAnalyses.lapBId, key.lapBId),
    eq(compareAnalyses.kind, key.kind),
  );
}

export async function getCompareAnalysis(
  idA: number,
  idB: number,
  kind: string = "inputs",
): Promise<AnalysisRow | null> {
  const row = await readDb.select({
    analysis: compareAnalyses.analysis,
    inputTokens: compareAnalyses.inputTokens,
    outputTokens: compareAnalyses.outputTokens,
    costUsd: compareAnalyses.costUsd,
    durationMs: compareAnalyses.durationMs,
    model: compareAnalyses.model,
    staleReason: compareAnalyses.staleReason,
  })
    .from(compareAnalyses)
    .where(matchesCompareKey(compareCacheKey(idA, idB, kind)))
    .get();
  return row ? { ...row, staleReason: row.staleReason as AnalysisStaleReason | null } : null;
}


export async function saveCompareAnalysis(
  idA: number,
  idB: number,
  analysis: string,
  usage: AnalysisUsage,
  kind: string = "inputs",
): Promise<void> {
  const key = compareCacheKey(idA, idB, kind);
  const existing = await readDb.select({ id: compareAnalyses.id })
    .from(compareAnalyses)
    .where(matchesCompareKey(key))
    .get();

  const values = analysisValues(analysis, usage);

  if (existing) {
    await withDatabaseWrite(() => db.update(compareAnalyses)
      .set(values)
      .where(matchesCompareKey(key))
      .run());
  } else {
    await withDatabaseWrite(() => db.insert(compareAnalyses)
      .values({ ...key, ...values })
      .run());
  }
}


export async function deleteCompareAnalysis(
  idA: number,
  idB: number,
  kind: string = "inputs",
): Promise<void> {
  const key = compareCacheKey(idA, idB, kind);
  await withDatabaseWrite(() => db.delete(compareAnalyses)
    .where(matchesCompareKey(key))
    .run());
}
