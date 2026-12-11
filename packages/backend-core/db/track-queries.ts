import { and, eq, sql } from "drizzle-orm";
import { db, readDb } from "@raceiq/db"
import { withDatabaseWrite } from "@raceiq/db/write-coordination";
import { laps, sessions, trackCorners, trackOutlines } from "@raceiq/db/schema";
import type { GameId } from "@raceiq/shared/games/ids";
import type { Corner } from "../lap-analysis/corners"

export async function getLapCountsByTrack(gameId: GameId): Promise<Map<string, number>> {
  const rows = await readDb.select({ trackId: sessions.trackId, count: sql<number>`count(*)` })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(eq(sessions.gameId, gameId), sql`${sessions.trackId} != ''`))
    .groupBy(sessions.trackId)
    .all();
  return new Map(rows.map((r) => [r.trackId, Number(r.count)]));
}

export async function getCorners(
  trackId: string,
  gameId: GameId,
  options?: { manualOnly?: boolean },
): Promise<Corner[]> {
  const rows = await readDb.select({
    cornerIndex: trackCorners.cornerIndex,
    label: trackCorners.label,
    distanceStart: trackCorners.distanceStart,
    distanceEnd: trackCorners.distanceEnd,
  })
    .from(trackCorners)
    .where(and(
      eq(trackCorners.trackId, trackId),
      eq(trackCorners.gameId, gameId),
      options?.manualOnly ? eq(trackCorners.isAuto, false) : undefined,
    ))
    .orderBy(trackCorners.cornerIndex)
    .all();

  return rows.map((r) => ({
    index: r.cornerIndex,
    label: r.label,
    distanceStart: r.distanceStart,
    distanceEnd: r.distanceEnd,
  }));
}

/**
 * Save/update corner definitions for a track.
 * Replaces all existing corners for that track.
 */

export async function saveCorners(
  trackId: string,
  corners: Corner[],
  gameId: GameId,
  isAuto: boolean = false
): Promise<void> {
  await withDatabaseWrite(() => db.delete(trackCorners)
    .where(and(eq(trackCorners.trackId, trackId), eq(trackCorners.gameId, gameId)))
    .run());

  // Insert new corners
  if (corners.length > 0) {
    await withDatabaseWrite(() => db.insert(trackCorners)
      .values(
        corners.map((c) => ({
          trackId,
          cornerIndex: c.index,
          label: c.label,
          distanceStart: c.distanceStart,
          distanceEnd: c.distanceEnd,
          isAuto,
          gameId,
        }))
      )
      .run());
  }
}

/**
 * Find the first lap for a given track (to use for auto-detection).
 * Returns the lap ID or null if no laps exist for this track.
 */

export async function getTrackOutline(
  trackId: string,
  gameId: GameId
): Promise<{ x: number; z: number; speed: number }[] | null> {
  const row = await readDb.select({ outline: trackOutlines.outline })
    .from(trackOutlines)
    .where(and(eq(trackOutlines.trackId, trackId), eq(trackOutlines.gameId, gameId)))
    .get();

  if (!row) return null;
  const outlineBuf = row.outline as Buffer;
  const decompressed = Bun.gunzipSync(outlineBuf.buffer.slice(outlineBuf.byteOffset, outlineBuf.byteOffset + outlineBuf.byteLength) as ArrayBuffer);
  return JSON.parse(new TextDecoder().decode(decompressed));
}

