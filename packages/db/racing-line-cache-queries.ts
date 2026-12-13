import { and, eq, inArray, sql } from "drizzle-orm";
import { db, readDb } from "./index";
import { withDatabaseWrite } from "./write-coordination";
import { laps, racingLineCache, racingLineLaps } from "./schema";

export interface RacingLineCacheRow {
  gameId: string;
  trackId: string;
  carId: string;
  lapSetHash: string;
  algorithmVersion: number;
  /** Relative to the data dir. */
  filePath: string;
  computedAt: string;
}

export interface RacingLineKey {
  gameId: string;
  trackId: string;
  carId: string;
}

const matchesKey = (key: RacingLineKey) =>
  and(eq(racingLineCache.gameId, key.gameId), eq(racingLineCache.trackId, key.trackId), eq(racingLineCache.carId, key.carId));

const linksMatchKey = (key: RacingLineKey) =>
  and(eq(racingLineLaps.gameId, key.gameId), eq(racingLineLaps.trackId, key.trackId), eq(racingLineLaps.carId, key.carId));

export async function getRacingLineCache(
  gameId: string,
  trackId: string,
  carId: string,
): Promise<RacingLineCacheRow | null> {
  const row = await readDb.select().from(racingLineCache).where(matchesKey({ gameId, trackId, carId })).get();
  return row ?? null;
}

/** The personal line a lap was built into, if any. */
export async function getRacingLineForLap(lapId: number): Promise<RacingLineCacheRow | null> {
  const row = await readDb
    .select({ cache: racingLineCache })
    .from(racingLineLaps)
    .innerJoin(
      racingLineCache,
      and(
        eq(racingLineCache.gameId, racingLineLaps.gameId),
        eq(racingLineCache.trackId, racingLineLaps.trackId),
        eq(racingLineCache.carId, racingLineLaps.carId),
      ),
    )
    .where(eq(racingLineLaps.lapId, lapId))
    .get();
  return row?.cache ?? null;
}

export async function getRacingLineKeysForLap(lapId: number): Promise<RacingLineKey[]> {
  return readDb
    .select({ gameId: racingLineLaps.gameId, trackId: racingLineLaps.trackId, carId: racingLineLaps.carId })
    .from(racingLineLaps)
    .where(eq(racingLineLaps.lapId, lapId))
    .all();
}

export async function getRacingLineKeysForSession(sessionId: number): Promise<RacingLineKey[]> {
  return readDb
    .selectDistinct({ gameId: racingLineLaps.gameId, trackId: racingLineLaps.trackId, carId: racingLineLaps.carId })
    .from(racingLineLaps)
    .innerJoin(laps, eq(laps.id, racingLineLaps.lapId))
    .where(eq(laps.sessionId, sessionId))
    .all();
}

/** Upserts the cache row and replaces the lap links for its key; laps deleted in the meantime are skipped. */
export async function putRacingLineCache(row: RacingLineCacheRow, lapIds: readonly number[]): Promise<void> {
  await withDatabaseWrite(() =>
    db.transaction(async (tx) => {
      await tx
        .insert(racingLineCache)
        .values(row)
        .onConflictDoUpdate({
          target: [racingLineCache.gameId, racingLineCache.trackId, racingLineCache.carId],
          set: {
            lapSetHash: row.lapSetHash,
            algorithmVersion: row.algorithmVersion,
            filePath: row.filePath,
            computedAt: row.computedAt,
          },
        })
        .run();
      await tx.delete(racingLineLaps).where(linksMatchKey(row)).run();
      if (!lapIds.length) return;
      const existing = await tx.select({ id: laps.id }).from(laps).where(inArray(laps.id, [...lapIds])).all();
      if (!existing.length) return;
      await tx
        .insert(racingLineLaps)
        .values(existing.map(({ id }) => ({ lapId: id, gameId: row.gameId, trackId: row.trackId, carId: row.carId })))
        .run();
    }),
  );
}

/** Removes the row and its links; returns the file to delete, or null when there was no row. */
export async function deleteRacingLineCache(key: RacingLineKey): Promise<string | null> {
  return withDatabaseWrite(() =>
    db.transaction(async (tx) => {
      const [removed] = await tx.delete(racingLineCache).where(matchesKey(key)).returning({ filePath: racingLineCache.filePath }).all();
      await tx.delete(racingLineLaps).where(linksMatchKey(key)).run();
      return removed?.filePath ?? null;
    }),
  );
}

/** Deletes cache rows of the given keys that no longer have any existing basis lap; returns their files. */
export async function deleteOrphanedRacingLines(keys: readonly RacingLineKey[]): Promise<string[]> {
  const files: string[] = [];
  for (const key of keys) {
    const remaining = await readDb
      .select({ lapId: racingLineLaps.lapId })
      .from(racingLineLaps)
      .where(and(linksMatchKey(key), inArray(racingLineLaps.lapId, sql`(select id from laps)`)))
      .limit(1)
      .all();
    if (remaining.length) continue;
    const filePath = await deleteRacingLineCache(key);
    if (filePath) files.push(filePath);
  }
  return files;
}
