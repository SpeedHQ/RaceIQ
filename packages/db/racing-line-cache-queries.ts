import { and, eq } from "drizzle-orm";
import { db, readDb } from "./index";
import { withDatabaseWrite } from "./write-coordination";
import { racingLineCache } from "./schema";

export interface RacingLineCacheRow {
  gameId: string;
  trackId: string;
  carId: string;
  lapSetHash: string;
  algorithmVersion: number;
  payload: string;
  computedAt: string;
}

export async function getRacingLineCache(
  gameId: string,
  trackId: string,
  carId: string,
): Promise<RacingLineCacheRow | null> {
  const row = await readDb
    .select()
    .from(racingLineCache)
    .where(and(eq(racingLineCache.gameId, gameId), eq(racingLineCache.trackId, trackId), eq(racingLineCache.carId, carId)))
    .get();
  return row ?? null;
}

export async function putRacingLineCache(row: RacingLineCacheRow): Promise<void> {
  await withDatabaseWrite(() =>
    db
      .insert(racingLineCache)
      .values(row)
      .onConflictDoUpdate({
        target: [racingLineCache.gameId, racingLineCache.trackId, racingLineCache.carId],
        set: {
          lapSetHash: row.lapSetHash,
          algorithmVersion: row.algorithmVersion,
          payload: row.payload,
          computedAt: row.computedAt,
        },
      })
      .run(),
  );
}
