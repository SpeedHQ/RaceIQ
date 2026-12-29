import { and, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { db } from "./index";
import { experiments, experimentRuns, experimentVersions, laps, sessions } from "./schema";
import { withDatabaseWrite } from "./write-coordination";

export type ExperimentRunRow = typeof experimentRuns.$inferSelect;
export type ExperimentRunPatch = Partial<Omit<typeof experimentRuns.$inferInsert, "id" | "experimentId" | "revision">>;

const runLapColumns = {
  id: laps.id,
  lapTime: laps.lapTime,
  isValid: laps.isValid,
  classification: laps.classification,
  invalidReason: laps.invalidReason,
  experimentRunId: laps.experimentRunId,
  experimentVersionId: laps.experimentVersionId,
  experimentOuting: laps.experimentOuting,
  experimentExcluded: laps.experimentExcluded,
  experimentExcludedSource: laps.experimentExcludedSource,
};

export async function getOpenRun(): Promise<ExperimentRunRow | null> {
  return (await db.select().from(experimentRuns).where(ne(experimentRuns.state, "ended")).get()) ?? null;
}

export async function getRun(id: number): Promise<ExperimentRunRow | null> {
  return (await db.select().from(experimentRuns).where(eq(experimentRuns.id, id)).get()) ?? null;
}

export function insertRun(values: typeof experimentRuns.$inferInsert): Promise<number> {
  return withDatabaseWrite(async () => (await db.insert(experimentRuns).values(values).returning({ id: experimentRuns.id }).get()).id);
}

/** Applies a change and bumps the revision in the same statement. */
export async function updateRun(id: number, patch: ExperimentRunPatch): Promise<void> {
  await withDatabaseWrite(() => db.update(experimentRuns).set({ ...patch, revision: sql`${experimentRuns.revision} + 1` }).where(eq(experimentRuns.id, id)).run());
}

export async function getRunExperiment(id: number) {
  return (await db.select().from(experiments).where(eq(experiments.id, id)).get()) ?? null;
}

export async function setExperimentIdentity(id: number, identity: { carId?: string; trackId?: string }): Promise<void> {
  await withDatabaseWrite(() => db.update(experiments).set(identity).where(eq(experiments.id, id)).run());
}

export async function getRunVersion(id: number) {
  return (await db.select({
    id: experimentVersions.id,
    experimentId: experimentVersions.experimentId,
    label: experimentVersions.label,
    kind: experimentVersions.kind,
    setupPath: experimentVersions.setupPath,
    parentVersionId: experimentVersions.parentVersionId,
    appliedChanges: experimentVersions.appliedChanges,
  }).from(experimentVersions).where(eq(experimentVersions.id, id)).get()) ?? null;
}

export async function getRunSession(id: number) {
  return (await db.select({ gameId: sessions.gameId, carId: sessions.carId, trackId: sessions.trackId, sessionType: sessions.sessionType })
    .from(sessions).where(eq(sessions.id, id)).get()) ?? null;
}

export async function getRunLap(id: number) {
  return (await db.select(runLapColumns).from(laps).where(eq(laps.id, id)).get()) ?? null;
}

export function getLapsInRun(runId: number) {
  return db.select(runLapColumns).from(laps).where(eq(laps.experimentRunId, runId)).orderBy(laps.id).all();
}

export async function hasLapInOuting(runId: number, outing: number): Promise<boolean> {
  return (await db.select({ id: laps.id }).from(laps).where(and(eq(laps.experimentRunId, runId), eq(laps.experimentOuting, outing))).get()) !== undefined;
}

export function getLapsOfVersion(versionId: number) {
  return db.select({ ...runLapColumns, sectorTimes: laps.sectorTimes, fuelPerLap: laps.fuelPerLap, rawFrameCount: laps.rawFrameCount })
    .from(laps).where(eq(laps.experimentVersionId, versionId)).orderBy(laps.id).all();
}

export async function assignUnassignedLaps(runId: number, versionId: number, lapIds: number[]): Promise<void> {
  await withDatabaseWrite(() => db.update(laps).set({ experimentVersionId: versionId })
    .where(and(inArray(laps.id, lapIds), eq(laps.experimentRunId, runId), isNull(laps.experimentVersionId))).run());
}

export async function getRecentLapTime(identity: { gameId: string; carId: string; trackId: string }): Promise<number | null> {
  const row = await db.select({ lapTime: laps.lapTime }).from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(
      eq(sessions.gameId, identity.gameId),
      eq(sessions.carId, identity.carId),
      eq(sessions.trackId, identity.trackId),
      eq(laps.isValid, true),
      sql`${laps.lapTime} > 0`,
    ))
    .orderBy(desc(laps.id))
    .get();
  return row?.lapTime ?? null;
}
