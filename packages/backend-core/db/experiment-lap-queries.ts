import { eq, desc, and, inArray, isNull } from "drizzle-orm";
import { db, readDb } from "@raceiq/db"
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { toLapMeta } from "@raceiq/db/lap-meta";
import { withLapProcessingMetadata } from "./lap-read-queries";
import { sessions, laps, tunes, experiments, experimentActions, sessionCaptureSplitJobs } from "@raceiq/db/schema";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { GameId } from "@raceiq/shared/games/ids";

export async function setLapExperimentExcluded(
  lapId: number,
  excluded: boolean,
  guard?: { sessionId: number; expectedHeadVersionId: number | null; allowedLapIds: readonly number[] },
  action?: { kind: string; inversePayload: unknown },
): Promise<{ ok: boolean; prev: boolean; experimentId: number | null }> {
  if (!guard) {
    const row = await readDb.select({ experimentExcluded: laps.experimentExcluded, experimentId: laps.experimentId })
      .from(laps).where(eq(laps.id, lapId)).get();
    if (!row) return { ok: false, prev: false, experimentId: null };
    const result = await withDatabaseWrite(() => db.update(laps)
      .set({ experimentExcluded: excluded ? 1 : null, experimentExcludedSource: "manual" })
      .where(eq(laps.id, lapId)).run());
    return { ok: result.rowsAffected > 0, prev: Boolean(row.experimentExcluded), experimentId: row.experimentId };
  }
  return withDatabaseWrite(() => db.transaction(async (tx) => {
    const row = await tx.select({
      experimentExcluded: laps.experimentExcluded, experimentExcludedSource: laps.experimentExcludedSource,
      experimentId: laps.experimentId, experimentVersionId: laps.experimentVersionId,
    }).from(laps).where(eq(laps.id, lapId)).get();
    if (!row) return { ok: false, prev: false, experimentId: null };
    const prev = Boolean(row.experimentExcluded);
    if (!guard.allowedLapIds.includes(lapId)) return { ok: false, prev, experimentId: row.experimentId };
    const current = await tx.select({ headVersionId: experiments.headVersionId })
      .from(experiments).where(eq(experiments.id, guard.sessionId)).get();
    if (!current || current.headVersionId !== guard.expectedHeadVersionId) return { ok: false, prev, experimentId: row.experimentId };
    const belongsToBranch = row.experimentId === guard.sessionId &&
      (guard.expectedHeadVersionId == null ? row.experimentVersionId == null : row.experimentVersionId === guard.expectedHeadVersionId);
    if (!belongsToBranch) return { ok: false, prev, experimentId: row.experimentId };
    await tx.update(laps).set({ experimentExcluded: excluded ? 1 : null, experimentExcludedSource: "manual" })
      .where(and(eq(laps.id, lapId),
        eq(laps.experimentId, guard.sessionId),
        guard.expectedHeadVersionId == null ? isNull(laps.experimentVersionId) : eq(laps.experimentVersionId, guard.expectedHeadVersionId))).run();
    if (action) await tx.insert(experimentActions).values({
      experimentId: guard.sessionId, kind: action.kind,
      inversePayload: JSON.stringify({ ...action.inversePayload as object, prevExcluded: prev, prevExcludedSource: row.experimentExcludedSource ?? null }),
    }).run();
    return { ok: true, prev, experimentId: row.experimentId };
  }));
}

/**
 * Read the scope laps `reconcileAutoExclusions` (packages/experiments/auto-exclude.ts)
 * ranks over: every lap sharing `(experiment_id, tune_id)`, with just the
 * columns the fastest-5 rule needs.
 */

export async function getLapsForExclusionScope(
  experimentId: number,
  tuneId: number,
): Promise<
  { id: number; lapTime: number; isValid: boolean; invalidReason: string | null; classification: LapMeta["classification"]; experimentExcluded: boolean; experimentExcludedSource: "auto" | "manual" | null }[]
> {
  const rows = await readDb
    .select({
      id: laps.id,
      lapTime: laps.lapTime,
      isValid: laps.isValid,
      classification: laps.classification,
      invalidReason: laps.invalidReason,
      experimentExcluded: laps.experimentExcluded,
      experimentExcludedSource: laps.experimentExcludedSource,
    })
    .from(laps)
    .where(and(eq(laps.experimentId, experimentId), eq(laps.tuneId, tuneId)))
    .all();
  return rows.map((r) => ({
    id: r.id,
    lapTime: r.lapTime,
    isValid: Boolean(r.isValid),
    invalidReason: r.invalidReason,
    experimentExcluded: Boolean(r.experimentExcluded),
    classification: r.classification,
    experimentExcludedSource: (r.experimentExcludedSource as "auto" | "manual" | null) ?? null,
  }));
}

/**
 * Write an auto-pass exclusion decision for a lap. Always stamps
 * `experimentExcludedSource = 'auto'` — manual decisions never go through this
 * path (see `setLapExperimentExcluded`).
 */

export async function setLapAutoExclusion(lapId: number, excluded: boolean): Promise<void> {
  await withDatabaseWrite(() => db
    .update(laps)
    .set({ experimentExcluded: excluded ? 1 : null, experimentExcludedSource: "auto" })
    .where(eq(laps.id, lapId))
    .run());
}

/**
 * Read back the `(experiment_id, tune_id)` scope key a just-inserted lap
 * was stamped with, so the caller can decide whether to run
 * `reconcileAutoExclusions` (skipped when either is null — see
 * docs/architecture/setup-engineer.md §Trigger).
 */

export async function getLapExperimentScope(
  lapId: number,
): Promise<{ experimentId: number | null; tuneId: number | null }> {
  const row = await readDb.select({ experimentId: laps.experimentId, tuneId: laps.tuneId })
    .from(laps)
    .where(eq(laps.id, lapId))
    .get();
  return { experimentId: row?.experimentId ?? null, tuneId: row?.tuneId ?? null };
}

const experimentLapSelection = {
  id: laps.id,
  sessionId: laps.sessionId,
  lapNumber: laps.lapNumber,
  lapTime: laps.lapTime,
  classification: laps.classification,
  isValid: laps.isValid,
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
  rawFile: sessions.rawFile,
  captureManifestFile: sessions.captureManifestFile,
  capturePhase: sessionCaptureSplitJobs.status,
  sectorTimes: laps.sectorTimes,
  source: sessions.source,
  experimentId: laps.experimentId,
  experimentVersionId: laps.experimentVersionId,
  experimentExcluded: laps.experimentExcluded,
  experimentExcludedSource: laps.experimentExcludedSource,
  fuelPerLap: laps.fuelPerLap,
  tyreWear: laps.tyreWear,
  tyreCompound: laps.tyreCompound,
};

/**
 * Insert a completed lap with compressed telemetry.
 */

export async function getLapsForExperiment(experimentId: number): Promise<LapMeta[]> {
  const rows = await readDb.select(experimentLapSelection)
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .where(eq(laps.experimentId, experimentId))
    .orderBy(desc(laps.id))
    .all();

  return (await withLapProcessingMetadata(rows)).map(toLapMeta);
}

/**
 * Laps explicitly stamped to one tuning TEST (setup version) — the current
 * run's pool (migration v29). Same shape as getLapsForExperiment but scoped
 * to a single branch node so the clean-lap aggregate reflects exactly the laps
 * driven on that setup. Newest-first.
 */

export async function getLapMetaForExperimentVersion(experimentVersionId: number): Promise<LapMeta[]> {
  // fallow-ignore-next-line code-duplication -- Drizzle infers the row type from each select, so the shared joins stay in the query
  const rows = await readDb.select({ ...experimentLapSelection, rawFrameCount: laps.rawFrameCount })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .where(eq(laps.experimentVersionId, experimentVersionId))
    .orderBy(desc(laps.id))
    .all();

  return (await withLapProcessingMetadata(rows)).map(toLapMeta);
}

/**
 * Candidate laps for "Add laps from history": laps matching this tuning session's game + car + track that aren't
 * already stamped to ANY tuning session. Missing IDs match any for that dimension.
 * Newest-first, same shape as getLapsForExperiment.
 */

export async function getImportableLapsForExperiment(
  gameId: GameId,
  carId: string | null,
  trackId: string | null,
): Promise<LapMeta[]> {
  const conds = [eq(sessions.gameId, gameId), isNull(laps.experimentId)];
  if (carId != null) conds.push(eq(sessions.carId, carId));
  if (trackId != null) conds.push(eq(sessions.trackId, trackId));

  const rows = await readDb.select(experimentLapSelection)
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(tunes, eq(laps.tuneId, tunes.id))
    .leftJoin(sessionCaptureSplitJobs, eq(sessionCaptureSplitJobs.sessionId, sessions.id))
    .where(and(...conds))
    .orderBy(desc(laps.id))
    .all();

  return (await withLapProcessingMetadata(rows)).map(toLapMeta);
}

/**
 * Stamp a batch of laps onto a tuning session (and optional test/branch) —
 * "Add laps from history" attach step. Only laps that are currently unstamped
 * (`experimentId IS NULL`) are touched, so a lapIds list stale from a
 * concurrent import can't steal laps from another session. Returns the ids
 * actually updated.
 */

export async function importLapsToExperiment(
  experimentId: number,
  lapIds: number[],
  experimentVersionId: number | null,
): Promise<number[]> {
  if (lapIds.length === 0) return [];
  const result = await withDatabaseWrite(() => db
    .update(laps)
    .set({ experimentId, experimentVersionId })
    .where(and(inArray(laps.id, lapIds), isNull(laps.experimentId)))
    .returning({ id: laps.id })
    .all());
  return result.map((r) => r.id);
}

/**
 * Undo inverse for `importLapsToExperiment`: clear only rows that still belong
 * to the same experiment. A stale undo must never clear a later reassignment.
 */
export async function unstampLapsFromExperiment(experimentId: number, lapIds: number[]): Promise<void> {
  if (lapIds.length === 0) return;
  await withDatabaseWrite(() => db
    .update(laps)
    .set({ experimentId: null, experimentVersionId: null })
    .where(and(inArray(laps.id, lapIds), eq(laps.experimentId, experimentId)))
    .run());
}
