import { and, asc, count, eq } from "drizzle-orm";
import { db, readDb } from "./index";
import { laps, sessions, timeAttackRuns } from "./schema";
import { withDatabaseWrite } from "./write-coordination";

export interface TimeAttackRunInput {
  lapId: number;
  map: string;
  routeId: string;
  splitsMs: (number | null)[];
}

export async function insertTimeAttackRun(run: TimeAttackRunInput): Promise<void> {
  await withDatabaseWrite(() => db.insert(timeAttackRuns).values({ ...run, splitsMs: JSON.stringify(run.splitsMs) }).run());
}

export interface TimeAttackRunRow {
  lapId: number;
  sessionId: number;
  routeId: string;
  totalMs: number;
  splitsMs: (number | null)[];
  /** The run's lap counts; a car reset or track-limits cut invalidates it. */
  isValid: boolean;
  carId: string;
  /** ISO-8601 UTC. */
  recordedAt: string;
}

/** Recorded runs on a free-roam map, optionally one route, fastest first then oldest first. */
export async function getTimeAttackRuns(map: string, routeId?: string): Promise<TimeAttackRunRow[]> {
  const rows = await readDb.select({
    lapId: timeAttackRuns.lapId,
    sessionId: laps.sessionId,
    routeId: timeAttackRuns.routeId,
    lapTime: laps.lapTime,
    splitsMs: timeAttackRuns.splitsMs,
    isValid: laps.isValid,
    carId: sessions.carId,
    createdAt: laps.createdAt,
  })
    .from(timeAttackRuns)
    .innerJoin(laps, eq(laps.id, timeAttackRuns.lapId))
    .innerJoin(sessions, eq(sessions.id, laps.sessionId))
    .where(routeId === undefined ? eq(timeAttackRuns.map, map) : and(eq(timeAttackRuns.map, map), eq(timeAttackRuns.routeId, routeId)))
    .orderBy(asc(laps.lapTime), asc(laps.createdAt), asc(laps.id))
    .all();
  return rows.map(({ lapTime, createdAt, splitsMs, ...row }) => ({
    ...row,
    totalMs: Math.round(lapTime * 1000),
    // Stored JSON written by insertTimeAttackRun.
    splitsMs: JSON.parse(splitsMs),
    // SQLite `datetime('now')` is UTC without a zone marker.
    recordedAt: `${createdAt.replace(" ", "T")}Z`,
  }));
}

/** How many runs are recorded on a free-roam map (`map` is `AcEvoFreeRoamMap.key`). */
export async function countTimeAttackRuns(map: string): Promise<number> {
  const row = await readDb.select({ runs: count() }).from(timeAttackRuns).where(eq(timeAttackRuns.map, map)).get();
  return row?.runs ?? 0;
}

/** Distinct routes with at least one recorded run on a free-roam map. */
export async function getTimeAttackRouteIds(map: string): Promise<string[]> {
  const rows = await readDb.selectDistinct({ routeId: timeAttackRuns.routeId }).from(timeAttackRuns).where(eq(timeAttackRuns.map, map)).all();
  return rows.map(row => row.routeId);
}
