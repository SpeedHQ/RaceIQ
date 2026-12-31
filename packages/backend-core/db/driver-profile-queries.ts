import { and, eq, gt, isNull, lte, min, or, sql } from "drizzle-orm";
import { readDb } from "@raceiq/db";
import { laps, sessionResults, sessions } from "@raceiq/db/schema";
import type { GameId } from "@raceiq/shared/games/ids";

const driverOwned = (gameId: GameId) => and(eq(sessions.gameId, gameId), sql`COALESCE(${sessions.ownership}, 'mine') != 'others'`);

/** Driver-owned lap metadata recorded in `[from, to)`. */
export function getDriverOverviewLaps(gameId: GameId, from: string, to: string) {
  return readDb
    .select({
      id: laps.id,
      sessionId: laps.sessionId,
      lapNumber: laps.lapNumber,
      carId: sessions.carId,
      trackId: sessions.trackId,
      lapTime: laps.lapTime,
      isValid: laps.isValid,
      classification: laps.classification,
      createdAt: laps.createdAt,
    })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(driverOwned(gameId), sql`julianday(${laps.createdAt}) >= julianday(${from})`, sql`julianday(${laps.createdAt}) < julianday(${to})`))
    .all();
}

/** Every driver-owned lap of the game, or of one of its sessions, in recording order. */
export function getDriverCornerLaps(gameId: GameId, sessionId?: number) {
  return readDb
    .select({
      id: laps.id,
      sessionId: laps.sessionId,
      carId: sessions.carId,
      trackId: sessions.trackId,
      lapTime: laps.lapTime,
      isValid: laps.isValid,
      classification: laps.classification,
      createdAt: laps.createdAt,
    })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(driverOwned(gameId), sessionId === undefined ? undefined : eq(laps.sessionId, sessionId)))
    .orderBy(laps.id)
    .all();
}

/** All-time best valid pace lap per car and track. */
export async function getDriverPaceBests(gameId: GameId) {
  const rows = await readDb
    .select({ carId: sessions.carId, trackId: sessions.trackId, lapTime: min(laps.lapTime) })
    .from(laps)
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(
      driverOwned(gameId),
      eq(laps.isValid, true),
      or(isNull(laps.classification), eq(laps.classification, "pace")),
      gt(laps.lapTime, 0),
      lte(laps.lapTime, Number.MAX_VALUE),
    ))
    .groupBy(sessions.carId, sessions.trackId)
    .all();
  return rows.map((row) => ({ ...row, lapTime: row.lapTime! }));
}

/** Races started in `[from, to)` that recorded both a grid and a finishing position. */
export async function getDriverRaceResults(gameId: GameId, from: string, to: string) {
  const rows = await readDb
    .select({
      sessionId: sessions.id,
      createdAt: sessions.createdAt,
      finishingPosition: sessionResults.finishingPosition,
      gridPosition: sessionResults.qualifyingPosition,
    })
    .from(sessionResults)
    .innerJoin(sessions, eq(sessionResults.sessionId, sessions.id))
    .where(and(
      driverOwned(gameId),
      eq(sessionResults.sessionType, "race"),
      gt(sessionResults.finishingPosition, 0),
      gt(sessionResults.qualifyingPosition, 0),
      sql`julianday(${sessions.createdAt}) >= julianday(${from})`,
      sql`julianday(${sessions.createdAt}) < julianday(${to})`,
    ))
    .all();
  return rows.map((row) => ({ sessionId: row.sessionId, createdAt: row.createdAt, finishingPosition: row.finishingPosition!, gridPosition: row.gridPosition! }));
}
