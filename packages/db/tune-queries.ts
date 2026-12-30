import type { TuneLapStats } from "@raceiq/shared/racing/tuning/types";
import { paceLapCondition } from "./lap-eligibility";
import { eq, and, desc, sql, asc, notInArray, type SQL } from "drizzle-orm";
import { db, readDb } from "./index"
import { tunes, tuneAssignments, laps, sessions } from "./schema";
import { withDatabaseWrite } from "./write-coordination";


interface InsertTuneData {
  gameId: string;
  name: string;
  author: string;
  carId: string;
  category: string;
  trackId?: string | null;
  description: string;
  strengths?: string;
  weaknesses?: string;
  bestTracks?: string;
  strategies?: string;
  settings: string;
  unitSystem?: string;
  source?: string;
  catalogId?: string;
}

export async function insertTune(data: InsertTuneData): Promise<number> {
  return await withDatabaseWrite(async () => {
    const result = await db.insert(tunes).values({
      gameId: data.gameId,
      name: data.name,
      author: data.author,
      carId: data.carId,
      category: data.category,
      trackId: data.trackId ?? null,
      description: data.description,
      strengths: data.strengths ?? null,
      weaknesses: data.weaknesses ?? null,
      bestTracks: data.bestTracks ?? null,
      strategies: data.strategies ?? null,
      settings: data.settings,
      unitSystem: data.unitSystem ?? "metric",
      source: data.source ?? "user",
      catalogId: data.catalogId ?? null,
    }).returning({ id: tunes.id }).get();
    return result.id;
  });
}

async function getTuneLapStats(tuneConditions: SQL[]): Promise<Map<number, TuneLapStats>> {
  const eligible = sql<number>`(${laps.isValid} = 1 AND ${paceLapCondition()} AND ${laps.lapTime} > 0)`;
  const partition = sql`PARTITION BY ${tunes.id}, ${sessions.trackId}`;
  const ranked = readDb.select({
    tuneId: sql<number>`${tunes.id}`.as("stats_tune_id"),
    trackId: sessions.trackId,
    lapTime: laps.lapTime,
    sectorTimes: laps.sectorTimes,
    eligible: eligible.as("eligible"),
    lapCount: sql<number>`COUNT(*) OVER (${partition})`.as("lap_count"),
    position: sql<number>`ROW_NUMBER() OVER (${partition} ORDER BY ${eligible} DESC, ${laps.lapTime}, ${laps.id})`.as("position"),
  }).from(laps)
    .innerJoin(tunes, eq(laps.tuneId, tunes.id))
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(
      eq(sessions.gameId, tunes.gameId),
      eq(sessions.carId, tunes.carId),
      sql`(${tunes.trackId} IS NULL OR ${sessions.trackId} = ${tunes.trackId})`,
      notInArray(sessions.trackId, ["", "-1"]),
      ...tuneConditions,
    ))
    .as("ranked");
  const tracks = await readDb.select().from(ranked)
    .where(eq(ranked.position, 1))
    .orderBy(desc(ranked.lapCount), asc(ranked.trackId)).all();

  const byTuneId = new Map<number, TuneLapStats>();
  for (const track of tracks) {
    let stats = byTuneId.get(track.tuneId);
    if (!stats) {
      stats = { lapCount: 0, tracks: [] };
      byTuneId.set(track.tuneId, stats);
    }
    stats.lapCount += track.lapCount;
    stats.tracks.push({
      trackId: track.trackId,
      lapCount: track.lapCount,
      bestLapTime: track.eligible ? track.lapTime : null,
      sectorTimes: track.eligible ? track.sectorTimes : null,
    });
  }
  return byTuneId;
}

export async function getTunes(filters: { gameId?: string; carId?: string } = {}) {
  const conds: SQL[] = [];
  if (filters.gameId != null) conds.push(eq(tunes.gameId, filters.gameId));
  if (filters.carId != null) conds.push(eq(tunes.carId, filters.carId));
  const query = readDb.select().from(tunes).orderBy(desc(tunes.id));
  const rows = conds.length > 0 ? await query.where(and(...conds)).all() : await query.all();
  if (rows.length === 0) return [];

  const bestLaps = await readDb.select({
    tuneId: laps.tuneId,
    bestLapTime: sql<number>`MIN(${laps.lapTime})`,
  }).from(laps)
    .innerJoin(tunes, eq(laps.tuneId, tunes.id))
    .innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(and(
      sql`${laps.tuneId} IS NOT NULL`,
      eq(laps.isValid, true),
      paceLapCondition(),
      sql`${laps.lapTime} > 0`,
      eq(sessions.gameId, tunes.gameId),
      eq(sessions.carId, tunes.carId),
      sql`(${tunes.trackId} IS NULL OR ${sessions.trackId} = ${tunes.trackId})`,
      ...(filters.carId != null ? [eq(tunes.carId, filters.carId)] : []),
    ))
    .groupBy(laps.tuneId).all();
  const bestLapByTuneId = new Map(bestLaps.map((row) => [row.tuneId, row.bestLapTime]));
  const lapStatsByTuneId = await getTuneLapStats(conds);
  return rows.map((row) => ({
    ...row,
    bestLapTime: bestLapByTuneId.get(row.id) ?? null,
    lapStats: lapStatsByTuneId.get(row.id) ?? { lapCount: 0, tracks: [] },
  }));
}

export async function getTuneById(id: number) {
  return (await readDb.select().from(tunes).where(eq(tunes.id, id)).get()) ?? null;
}

export async function updateTune(id: number, data: Partial<Omit<InsertTuneData, "gameId">>): Promise<boolean> {
  const sets: Record<string, any> = { updatedAt: sql`(datetime('now'))` };
  if (data.name !== undefined) sets.name = data.name;
  if (data.author !== undefined) sets.author = data.author;
  if (data.carId !== undefined) sets.carId = data.carId;
  if (data.category !== undefined) sets.category = data.category;
  if (data.trackId !== undefined) sets.trackId = data.trackId;
  if (data.description !== undefined) sets.description = data.description;
  if (data.strengths !== undefined) sets.strengths = data.strengths;
  if (data.weaknesses !== undefined) sets.weaknesses = data.weaknesses;
  if (data.bestTracks !== undefined) sets.bestTracks = data.bestTracks;
  if (data.strategies !== undefined) sets.strategies = data.strategies;
  if (data.settings !== undefined) sets.settings = data.settings;
  if (data.unitSystem !== undefined) sets.unitSystem = data.unitSystem;
  return await withDatabaseWrite(async () => {
    const result = await db.update(tunes).set(sets).where(eq(tunes.id, id)).returning().all();
    return result.length > 0;
  });
}

export async function getTuneUsage(id: number) {
  const [tune] = await readDb.select({ id: tunes.id }).from(tunes).where(eq(tunes.id, id)).limit(1);
  if (!tune) return null;
  const rows = await readDb.select({
    sessionId: sessions.id, gameId: sessions.gameId, createdAt: sessions.createdAt,
    carId: sessions.carId, trackId: sessions.trackId, lapId: laps.id, lapNumber: laps.lapNumber,
  }).from(laps).innerJoin(sessions, eq(laps.sessionId, sessions.id))
    .where(eq(laps.tuneId, id)).orderBy(asc(sessions.id), asc(laps.id)).all();
  const grouped = new Map<number, {
    sessionId: number; gameId: string; createdAt: string; carId: string | null;
    trackId: string | null; laps: { id: number; lapNumber: number }[];
  }>();
  for (const row of rows) {
    let session = grouped.get(row.sessionId);
    if (!session) {
      session = { sessionId: row.sessionId, gameId: row.gameId, createdAt: row.createdAt, carId: row.carId, trackId: row.trackId, laps: [] };
      grouped.set(row.sessionId, session);
    }
    session.laps.push({ id: row.lapId, lapNumber: row.lapNumber });
  }
  const assignments = await readDb.select({
    gameId: tuneAssignments.gameId, carId: tuneAssignments.carId, trackId: tuneAssignments.trackId,
  }).from(tuneAssignments).where(eq(tuneAssignments.tuneId, id)).orderBy(asc(tuneAssignments.gameId), asc(tuneAssignments.carId), asc(tuneAssignments.trackId)).all();
  return { sessions: [...grouped.values()], assignments };
}
export async function deleteTune(id: number): Promise<boolean> {
  return await withDatabaseWrite(async () => {
    const result = await db.delete(tunes).where(eq(tunes.id, id)).returning().all();
    return result.length > 0;
  });
}

export async function setTuneAssignment(gameId: string, carId: string, trackId: string, tuneId: number): Promise<void> {
  await withDatabaseWrite(async () => {
    await db.insert(tuneAssignments).values({ gameId, carId, trackId, tuneId })
      .onConflictDoUpdate({
        target: [tuneAssignments.gameId, tuneAssignments.carId, tuneAssignments.trackId],
        targetWhere: sql`${tuneAssignments.carId} != '' AND ${tuneAssignments.trackId} != ''`,
        set: { tuneId },
      }).run();
  });
}

export async function getTuneAssignment(gameId: string, carId: string, trackId: string) {
  const row = await readDb.select({
    carId: tuneAssignments.carId, trackId: tuneAssignments.trackId, tuneId: tuneAssignments.tuneId, tuneName: tunes.name,
  }).from(tuneAssignments).innerJoin(tunes, eq(tuneAssignments.tuneId, tunes.id))
    .where(and(eq(tuneAssignments.gameId, gameId), eq(tuneAssignments.carId, carId), eq(tuneAssignments.trackId, trackId))).get();
  return row ?? null;
}

export async function getTuneAssignments(filters: { gameId?: string; carId?: string } = {}) {
  const conds = [];
  if (filters.gameId != null) conds.push(eq(tuneAssignments.gameId, filters.gameId));
  if (filters.carId != null) conds.push(eq(tuneAssignments.carId, filters.carId));
  const query = readDb.select({
    carId: tuneAssignments.carId, trackId: tuneAssignments.trackId, tuneId: tuneAssignments.tuneId, tuneName: tunes.name,
  }).from(tuneAssignments).innerJoin(tunes, eq(tuneAssignments.tuneId, tunes.id));
  return conds.length > 0 ? await query.where(and(...conds)).all() : await query.all();
}

export async function deleteTuneAssignment(gameId: string, carId: string, trackId: string): Promise<boolean> {
  return await withDatabaseWrite(async () => {
    const result = await db.delete(tuneAssignments)
      .where(and(eq(tuneAssignments.gameId, gameId), eq(tuneAssignments.carId, carId), eq(tuneAssignments.trackId, trackId)))
      .returning().all();
    return result.length > 0;
  });
}


export async function updateLapTune(lapId: number, tuneId: number | null): Promise<boolean> {
  return await withDatabaseWrite(async () => {
    const result = await db
      .update(laps)
      .set({ tuneId })
      .where(eq(laps.id, lapId))
      .returning()
      .all();
    return result.length > 0;
  });
}
