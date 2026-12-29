import { and, asc, desc, eq, gt, isNull, ne, sql } from "drizzle-orm";
import { readDb } from "@raceiq/db";
import { laps, sessions, timeAttackRuns } from "@raceiq/db/schema";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LogbookVisit } from "@raceiq/shared/racing/laps/logbook";

export async function getLogbookVisits(gameId: GameId): Promise<LogbookVisit[]> {
  // Stored values mix zoneless `datetime('now')` text and ISO strings, so normalise before sorting.
  const createdAt = sql<string>`strftime('%Y-%m-%dT%H:%M:%fZ', ${sessions.createdAt})`;
  const rows = await readDb.select({
    sessionId: sessions.id,
    trackId: sessions.trackId,
    carId: sessions.carId,
    createdAt,
    lapId: laps.id,
    lapTime: laps.lapTime,
    isValid: laps.isValid,
  })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .leftJoin(timeAttackRuns, eq(timeAttackRuns.lapId, laps.id))
    .where(and(
      eq(sessions.gameId, gameId),
      eq(sessions.ownership, "mine"),
      ne(sessions.trackId, ""),
      ne(sessions.carId, ""),
      gt(laps.lapTime, 0),
      isNull(timeAttackRuns.lapId),
    ))
    .orderBy(desc(createdAt), desc(sessions.id), asc(laps.lapNumber), asc(laps.id))
    .all();

  const visits: LogbookVisit[] = [];
  let visit: LogbookVisit | undefined;
  for (const row of rows) {
    if (visit?.sessionId !== row.sessionId) {
      visit = { sessionId: row.sessionId, trackId: row.trackId, carId: row.carId, createdAt: row.createdAt, laps: [] };
      visits.push(visit);
    }
    visit.laps.push({ id: row.lapId, time: row.lapTime, valid: row.isValid });
  }
  return visits;
}
