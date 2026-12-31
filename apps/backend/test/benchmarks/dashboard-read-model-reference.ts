import { client } from "@raceiq/db";
import { dashboardCarIdentity, dashboardTrackIdentity, type DashboardRequest, type DashboardResponse, type DashboardEntityTotal, type DashboardFavourite, type DashboardSessionType } from "@raceiq/shared/racing/sessions/dashboard";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { getTrackLengthMeters } from "@raceiq/backend-core/tracks/info";

type Row = Record<string, unknown>;
const n = (v: unknown): number => Number(v ?? 0);
const nullable = (v: unknown): number | null => v == null ? null : Number(v);
const sqlRows = (result: { rows: unknown[] }) => result.rows as Row[];
const entityIdentity = (gameId: GameId, raw: string | null, kind: "car" | "track") => kind === "car"
  ? dashboardCarIdentity(gameId, raw) ?? "" : dashboardTrackIdentity(gameId, raw) ?? "";

type PodiumFacts = { count: number; evidence: number };
function rank(rows: Row[], kind: "car" | "track", favourite: boolean, podiums: ReadonlyMap<string, PodiumFacts>): Array<DashboardFavourite & { laps: number }> {
  const byIdentity = new Map<string, DashboardFavourite & { laps: number }>();
  for (const row of rows) {
    const gameId = String(row.game_id) as GameId;
    const rawValue = kind === "car" ? row.car_id : row.track_id;
    const raw = rawValue == null ? null : String(rawValue);
    if (raw === null) continue;
    const identityKey = entityIdentity(gameId, raw, kind);
    if (!identityKey) continue;
    const seconds = n(favourite ? row.favourite_seconds : row.driven_seconds);
    const laps = n(favourite ? row.favourite_laps : row.positive_laps);
    const podiumFacts = podiums.get(identityKey);
    const current = byIdentity.get(identityKey) ?? { gameId, identity: raw, nativeId: raw, seconds: 0, laps: 0, sessions: 0, distanceMeters: null, distanceLaps: 0,
      podiums: podiumFacts?.evidence ? podiumFacts.count : null };
    current.seconds += seconds; current.laps += laps; current.sessions += n(row.sessions);
    byIdentity.set(identityKey, current);
  }
  return [...byIdentity.values()].filter((row) => row.laps > 0).sort((a, b) => b.seconds - a.seconds || b.laps - a.laps
    || a.gameId.localeCompare(b.gameId) || a.identity.localeCompare(b.identity));
}
function asEntity(item: DashboardFavourite & { laps: number }, total: number): DashboardEntityTotal {
  return { gameId: item.gameId, identity: item.identity, seconds: item.seconds, share: total ? item.seconds / total : 0 };
}

async function referenceTrackLengths(): Promise<(gameId: GameId, trackId: string | null) => number | null> {
  const rows = sqlRows(await client.execute(`SELECT s.game_id,s.track_id,MAX(st.capture_dirty=0 AND st.metadata_dirty=0) measured,
      MAX(CASE WHEN st.capture_dirty=0 AND st.metadata_dirty=0 THEN p.track_length_meters END) length_meters
    FROM sessions s JOIN dashboard_summary_state st ON st.session_id=s.id JOIN dashboard_session_summaries p ON p.session_id=s.id
    WHERE s.ownership='mine' GROUP BY s.game_id,s.track_id`));
  const byTrack = new Map(rows.map((row) => [`${row.game_id}:${row.track_id}`, row]));
  return (gameId, trackId) => {
    if (trackId === null || entityIdentity(gameId, trackId, "track") === "") return null;
    const row = byTrack.get(`${gameId}:${trackId}`);
    return nullable(row?.length_meters) ?? (n(row?.measured) ? null : getTrackLengthMeters(gameId, trackId));
  };
}
const PACE_LAP_SQL = "l.is_valid=1 AND l.lap_time>0 AND (l.classification IS NULL OR l.classification='pace')";

async function referenceNewPersonalBests(from: number, to: number, gameId: GameId | undefined): Promise<number> {
  const rows = sqlRows(await client.execute({ sql: `SELECT s.game_id,s.track_id,s.car_id,
      MIN(CASE WHEN li.created_at_ms<? THEN l.lap_time END) prior,MIN(CASE WHEN li.created_at_ms>=? THEN l.lap_time END) period
    FROM laps l JOIN dashboard_lap_index li ON li.lap_id=l.id JOIN sessions s ON s.id=l.session_id
    WHERE s.ownership='mine' AND li.created_at_ms<? AND ${PACE_LAP_SQL}${gameId ? " AND s.game_id=?" : ""}
    GROUP BY s.game_id,s.track_id,s.car_id`, args: [from, from, to, ...(gameId ? [gameId] : [])] }));
  return rows.filter((row) => {
    const game = String(row.game_id) as GameId;
    return entityIdentity(game, String(row.track_id ?? ""), "track") && entityIdentity(game, String(row.car_id ?? ""), "car")
      && row.period != null && (row.prior == null || n(row.period) < n(row.prior));
  }).length;
}

async function referencePersonalBestSessions(): Promise<Set<number>> {
  const rows = sqlRows(await client.execute(`SELECT s.id,s.game_id,s.track_id,s.car_id FROM laps l JOIN sessions s ON s.id=l.session_id
    JOIN dashboard_session_index si ON si.session_id=s.id WHERE s.ownership='mine' AND ${PACE_LAP_SQL}
    ORDER BY l.lap_time,si.created_at_ms,s.id`));
  const holders = new Map<string, number>();
  for (const row of rows) {
    const game = String(row.game_id) as GameId;
    const track = entityIdentity(game, String(row.track_id ?? ""), "track"), car = entityIdentity(game, String(row.car_id ?? ""), "car");
    const key = `${game}|${track}|${car}`;
    if (track && car && !holders.has(key)) holders.set(key, n(row.id));
  }
  return new Set(holders.values());
}

async function referenceActivity(to: number, gameId: GameId | undefined): Promise<DashboardResponse["activity"]> {
  const end = Math.ceil(to / 86_400_000) * 86_400_000, start = end - 112 * 86_400_000;
  const rows = sqlRows(await client.execute({ sql: `SELECT date(li.created_at_ms/1000,'unixepoch') day,SUM(l.lap_time) seconds
    FROM laps l JOIN dashboard_lap_index li ON li.lap_id=l.id JOIN sessions s ON s.id=l.session_id
    WHERE s.ownership='mine' AND l.lap_time>0 AND li.created_at_ms>=? AND li.created_at_ms<?${gameId ? " AND s.game_id=?" : ""}
    GROUP BY day`, args: [start, end, ...(gameId ? [gameId] : [])] }));
  const byDay = new Map(rows.map((row) => [String(row.day), n(row.seconds)]));
  return Array.from({ length: 112 }, (_, index) => {
    const day = new Date(start + index * 86_400_000).toISOString().slice(0, 10);
    return { day, drivenSeconds: byDay.get(day) ?? 0 };
  });
}

async function referencePersonalBests(gameId: GameId, lengthOf: (gameId: GameId, trackId: string | null) => number | null) {
  const rows = sqlRows(await client.execute({ sql: `SELECT s.track_id,SUM(CASE WHEN l.lap_time>0 THEN l.lap_time ELSE 0 END) seconds,
      MIN(CASE WHEN ${PACE_LAP_SQL} THEN l.lap_time END) best
    FROM laps l JOIN sessions s ON s.id=l.session_id WHERE s.ownership='mine' AND s.game_id=? GROUP BY s.track_id`, args: [gameId] }));
  const ranked = rows.filter((row) => row.best != null && entityIdentity(gameId, String(row.track_id ?? ""), "track"))
    .sort((a, b) => n(b.seconds) - n(a.seconds) || String(a.track_id).localeCompare(String(b.track_id))).slice(0, 5);
  return Promise.all(ranked.map(async (row) => {
    const identity = String(row.track_id);
    const setAt = await client.execute({ sql: `SELECT MIN(li.created_at_ms) set_at_ms
      FROM laps l JOIN dashboard_lap_index li ON li.lap_id=l.id JOIN sessions s ON s.id=l.session_id
      WHERE s.ownership='mine' AND s.game_id=? AND s.track_id=? AND l.lap_time=? AND ${PACE_LAP_SQL}`, args: [gameId, identity, n(row.best)] });
    return { identity, name: null, bestLapSeconds: n(row.best), setAt: new Date(n(setAt.rows[0]?.set_at_ms)).toISOString(), lengthMeters: lengthOf(gameId, identity) };
  }));
}

function referenceCars(rows: Row[], drivenSeconds: number, lengthOf: (gameId: GameId, trackId: string | null) => number | null) {
  const cars = new Map<string, { identity: string; name: null; seconds: number; laps: number; distanceMeters: number | null }>();
  for (const row of rows) {
    const gameId = String(row.game_id) as GameId, identity = String(row.car_id ?? "");
    if (!entityIdentity(gameId, identity, "car")) continue;
    const car = cars.get(identity) ?? { identity, name: null, seconds: 0, laps: 0, distanceMeters: null };
    const length = lengthOf(gameId, row.track_id == null ? null : String(row.track_id));
    car.seconds += n(row.driven_seconds); car.laps += n(row.lap_count);
    if (length !== null) car.distanceMeters = (car.distanceMeters ?? 0) + length * n(row.lap_count);
    cars.set(identity, car);
  }
  return [...cars.values()].filter((car) => car.seconds > 0)
    .sort((a, b) => b.seconds - a.seconds || b.laps - a.laps || a.identity.localeCompare(b.identity)).slice(0, 3)
    .map((car) => ({ ...car, share: car.seconds / drivenSeconds }));
}

/** SQL reference reads only source sessions, laps, results, and explicit fixture evidence. */
export async function sourceDashboardReference(request: DashboardRequest): Promise<DashboardResponse> {
  const from = Date.parse(request.from), to = Date.parse(request.to);
  const fromText = new Date(from).toISOString(), toText = new Date(to).toISOString();
  const bind = [from, to, from, to, ...(request.gameId ? [request.gameId] : [])];
  const lapBind = [from, to, ...(request.gameId ? [request.gameId] : [])];
  const whereScope = request.gameId ? " AND si.game_id=?" : "";
  const sessionScope = request.gameId ? " AND si.game_id=?" : "";
  const sourceLaps = sqlRows(await client.execute({ sql: `SELECT s.game_id,s.car_id,s.track_id,
      COUNT(l.id) lap_count,SUM(l.lap_time>0) positive_laps,SUM(l.is_valid=1 AND l.lap_time>0) valid_laps,
      SUM(CASE WHEN l.lap_time>0 THEN l.lap_time ELSE 0 END) driven_seconds,
      SUM(CASE WHEN l.is_valid=1 AND l.lap_time>0 THEN l.lap_time ELSE 0 END) valid_seconds,
      SUM(l.lap_time>0 AND COALESCE(l.invalid_reason,'')!='incomplete') favourite_laps,
      SUM(CASE WHEN l.lap_time>0 AND COALESCE(l.invalid_reason,'')!='incomplete' THEN l.lap_time ELSE 0 END) favourite_seconds,
      COUNT(DISTINCT l.session_id) sessions
    FROM laps l JOIN dashboard_lap_index li ON li.lap_id=l.id JOIN sessions s ON s.id=l.session_id
    JOIN dashboard_session_index si ON si.session_id=s.id
    WHERE si.ownership='mine' AND li.created_at_ms>=? AND li.created_at_ms<?${whereScope}
    GROUP BY s.game_id,s.car_id,s.track_id`, args: lapBind }));
  const totalRows = sqlRows(await client.execute({ sql: `SELECT COUNT(l.id) laps,SUM(l.lap_time>0) positive_laps,
      SUM(l.is_valid=1 AND l.lap_time>0) valid_laps,SUM(CASE WHEN l.lap_time>0 THEN l.lap_time ELSE 0 END) driven_seconds,
      SUM(CASE WHEN l.is_valid=1 AND l.lap_time>0 THEN l.lap_time ELSE 0 END) valid_seconds,
      MIN(CASE WHEN l.is_valid=1 AND l.lap_time>0 THEN l.lap_time END) best_lap_seconds,
      COUNT(DISTINCT s.game_id||':'||s.track_id) tracks,COUNT(DISTINCT s.game_id||':'||s.car_id) cars,
      COUNT(DISTINCT s.id) sessions
    FROM laps l JOIN dashboard_lap_index li ON li.lap_id=l.id JOIN sessions s ON s.id=l.session_id
      JOIN dashboard_session_index si ON si.session_id=s.id WHERE si.ownership='mine'
      AND li.created_at_ms>=? AND li.created_at_ms<?${whereScope}`, args: lapBind }));
  const totals = totalRows[0] ?? {};
  const cards = Object.fromEntries(KNOWN_GAME_IDS.map((gameId) => [gameId, { laps: 0, drivenSeconds: 0 }])) as DashboardResponse["cards"];
  const entityPodiumRows = sqlRows(await client.execute({ sql: `SELECT s.game_id,s.car_id,s.track_id,
      COUNT(DISTINCT CASE WHEN r.finishing_position IN (1,2,3) THEN s.id END) podiums,COUNT(DISTINCT s.id) evidence
    FROM session_results r JOIN sessions s ON s.id=r.session_id
    WHERE s.ownership='mine'
      AND CAST(strftime('%s',s.created_at) AS INTEGER)*1000+CAST(substr(strftime('%f',s.created_at),4,3) AS INTEGER)>=?
      AND CAST(strftime('%s',s.created_at) AS INTEGER)*1000+CAST(substr(strftime('%f',s.created_at),4,3) AS INTEGER)<?
      AND lower(trim(s.session_type)) LIKE 'race%' AND r.outcome_status='confirmed' AND r.classification='finished'
      AND r.finishing_position>0 AND r.finishing_position=CAST(r.finishing_position AS INTEGER)${request.gameId ? " AND s.game_id=?" : ""}
    GROUP BY s.game_id,s.car_id,s.track_id`,
    args: [from, to, ...(request.gameId ? [request.gameId] : [])] }));
  const carPodiums = new Map<string, PodiumFacts>(), trackPodiums = new Map<string, PodiumFacts>();
  for (const row of entityPodiumRows) {
    const gameId = String(row.game_id) as GameId;
    const carIdentity = entityIdentity(gameId, row.car_id == null ? null : String(row.car_id), "car");
    const trackIdentity = entityIdentity(gameId, row.track_id == null ? null : String(row.track_id), "track");
    for (const [podiumMap, identity] of [[carPodiums, carIdentity], [trackPodiums, trackIdentity]] as const) {
      const current = podiumMap.get(identity) ?? { count: 0, evidence: 0 };
      current.count += n(row.podiums); current.evidence += n(row.evidence);
      podiumMap.set(identity, current);
    }
  }
  const tracks = rank(sourceLaps, "track", false, trackPodiums), cars = rank(sourceLaps, "car", false, carPodiums);
  const favouriteTracks = rank(sourceLaps, "track", true, trackPodiums), favouriteCars = rank(sourceLaps, "car", true, carPodiums);
  const cardRows = sqlRows(await client.execute({
    sql: `SELECT s.game_id,COUNT(l.id) lap_count,
        SUM(CASE WHEN l.lap_time>0 THEN l.lap_time ELSE 0 END) driven_seconds
      FROM laps l JOIN sessions s ON s.id=l.session_id
      WHERE s.ownership='mine' AND julianday(l.created_at)>=julianday(?) AND julianday(l.created_at)<julianday(?)
      GROUP BY s.game_id`,
    args: [fromText, toText],
  }));
  for (const row of cardRows) {
    const card = cards[String(row.game_id) as GameId];
    card.laps += n(row.lap_count); card.drivenSeconds += n(row.driven_seconds);
  }
  const distributionTracks = [...tracks].sort((a, b) => b.seconds - a.seconds || a.gameId.localeCompare(b.gameId) || a.identity.localeCompare(b.identity));
  const totalTrackSeconds = distributionTracks.reduce((sum, item) => sum + item.seconds, 0);
  const othersSeconds = distributionTracks.slice(5).reduce((sum, row) => sum + row.seconds, 0);
  const trackTotal: DashboardResponse["trackDistribution"] = {
    totalSeconds: totalTrackSeconds, topFive: distributionTracks.slice(0, 5).map((row) => asEntity(row, totalTrackSeconds)),
    othersSeconds, othersShare: totalTrackSeconds ? othersSeconds / totalTrackSeconds : 0, othersCount: Math.max(0, distributionTracks.length - 5),
  };
  const consistencyRow = sqlRows(await client.execute({ sql: `WITH per_session AS (
      SELECT s.id,COUNT(*) n,AVG(l.lap_time) mean,AVG(l.lap_time*l.lap_time)-AVG(l.lap_time)*AVG(l.lap_time) variance
      FROM sessions s JOIN dashboard_session_index si ON si.session_id=s.id
      JOIN laps l ON l.session_id=s.id JOIN dashboard_lap_index li ON li.lap_id=l.id
      WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<? AND li.created_at_ms>=? AND li.created_at_ms<?
        AND l.is_valid=1 AND l.lap_time>0 AND s.car_id IS NOT NULL AND s.car_id!='' AND s.car_id!='-1'
        AND s.track_id IS NOT NULL AND s.track_id!='' AND s.track_id!='-1'${sessionScope}
      GROUP BY s.id HAVING COUNT(*)>=2
    ), deviations AS (SELECT sqrt(MAX(variance,0)) sd FROM per_session)
    SELECT COUNT(*) sessions,AVG(sd) average_sd,
      SUM(sd<0.1) b0,SUM(sd>=0.1 AND sd<0.2) b1,SUM(sd>=0.2 AND sd<0.5) b2,
      SUM(sd>=0.5 AND sd<1) b3,SUM(sd>=1 AND sd<2) b4,SUM(sd>=2 AND sd<=5) b5,SUM(sd>5) b6 FROM deviations`, args: bind }))[0] ?? {};
  const consistency: DashboardResponse["consistency"] = { sessions: n(consistencyRow.sessions), averageStandardDeviation: nullable(consistencyRow.average_sd),
    deviations: Array.from({ length: 7 }, (_, i) => n(consistencyRow[`b${i}`])) };
  const readRecent = async (period: readonly number[], limit: number) => sqlRows(await client.execute({ sql: `SELECT s.id,s.game_id,s.created_at,s.session_type,s.car_id,s.track_id,
      COUNT(l.id) lap_count,MIN(CASE WHEN l.is_valid=1 AND l.lap_time>0 THEN l.lap_time END) best_lap_seconds,
      (SELECT r.finishing_position FROM session_results r WHERE r.session_id=s.id AND lower(trim(s.session_type)) LIKE 'race%'
        AND r.outcome_status='confirmed' AND r.classification='finished' AND r.finishing_position>0) finishing_position
    FROM sessions s JOIN dashboard_session_index si ON si.session_id=s.id LEFT JOIN laps l ON l.session_id=s.id
    WHERE si.ownership='mine'${period.length ? " AND si.created_at_ms>=? AND si.created_at_ms<?" : ""}${sessionScope}
    GROUP BY s.id ORDER BY si.created_at_ms DESC,s.id DESC LIMIT ${limit}`, args: [...period, ...(request.gameId ? [request.gameId] : [])] }));
  const personalBestSessions = await referencePersonalBestSessions();
  const toRecentSession = async (row: Row): Promise<DashboardResponse["recentSessions"][number]> => ({
    id: n(row.id), gameId: String(row.game_id) as GameId, createdAt: new Date(String(row.created_at).replace(" ", "T") + (String(row.created_at).endsWith("Z") ? "" : "Z")).toISOString(),
    sessionType: row.session_type == null ? null : String(row.session_type),
    car: { id: row.car_id == null ? null : String(row.car_id), name: null },
    track: { id: row.track_id == null ? null : String(row.track_id), name: null },
    lapCount: n(row.lap_count),
    laps: sqlRows(await client.execute({ sql: "SELECT lap_time,is_valid FROM laps WHERE session_id=? AND lap_time>0 ORDER BY lap_number,id", args: [n(row.id)] }))
      .map((lap) => ({ seconds: n(lap.lap_time), isValid: n(lap.is_valid) === 1 })),
    bestLapSeconds: nullable(row.best_lap_seconds), finishingPosition: nullable(row.finishing_position),
    isPersonalBest: personalBestSessions.has(n(row.id)),
  });
  const recentSessions = await Promise.all((await readRecent([from, to], 10)).map(toRecentSession));
  const latestSession = (await Promise.all((await readRecent([], 1)).map(toRecentSession)))[0] ?? null;
  const calendarRows = sqlRows(await client.execute({ sql: `SELECT date(li.created_at_ms/1000,'unixepoch') day,
      SUM(l.is_valid=1 AND l.lap_time>0) valid_laps,SUM(l.lap_time>0) positive_laps,
      SUM(CASE WHEN l.lap_time>0 THEN l.lap_time ELSE 0 END) driven_seconds
    FROM laps l JOIN dashboard_lap_index li ON li.lap_id=l.id JOIN dashboard_session_index si ON si.session_id=l.session_id
    WHERE si.ownership='mine' AND li.created_at_ms>=? AND li.created_at_ms<?${whereScope}
    GROUP BY day ORDER BY day`, args: [from, to, ...(request.gameId ? [request.gameId] : [])] }));
  const calendarByDay = new Map(calendarRows.map((row) => [String(row.day), row]));
  const days: DashboardResponse["calendar"] = [];
  for (let stamp = Date.UTC(new Date(from).getUTCFullYear(), new Date(from).getUTCMonth(), new Date(from).getUTCDate()); stamp < to && days.length < 367; stamp += 86_400_000) {
    const day = new Date(stamp).toISOString().slice(0, 10), row = calendarByDay.get(day);
    const bucketFrom = Math.max(from, stamp), bucketTo = Math.min(to, stamp + 86_400_000);
    const valid = n(row?.valid_laps), positive = n(row?.positive_laps);
    const resultRows = sqlRows(await client.execute({ sql: `SELECT COUNT(*) podiums FROM session_results r
      JOIN dashboard_session_index si ON si.session_id=r.session_id
      WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<? AND date(si.created_at_ms/1000,'unixepoch')=?
      AND lower(trim(si.session_type)) LIKE 'race%' AND r.outcome_status='confirmed' AND r.classification='finished'
      AND r.finishing_position>0 AND r.finishing_position=CAST(r.finishing_position AS INTEGER)
      AND r.finishing_position IN (1,2,3)${whereScope}`,
      args: [from, to, day, ...(request.gameId ? [request.gameId] : [])] }));
    days.push({ day, from: new Date(bucketFrom).toISOString(), to: new Date(bucketTo).toISOString(), validLaps: valid, positiveLaps: positive,
      cleanRate: positive ? valid / positive : null, drivenSeconds: n(row?.driven_seconds), podiums: n(resultRows[0]?.podiums) });
  }
  const coverage = sqlRows(await client.execute({ sql: `SELECT COUNT(*) mine_sessions,MAX(st.source_revision) revision,
      SUM(CASE WHEN st.session_id IS NOT NULL AND st.metadata_dirty=0 AND st.capture_dirty=0 AND st.deleted=0
      AND st.processor_version=6 AND p.processor_version=6 AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision THEN 1 ELSE 0 END) ready_sessions
    FROM sessions s JOIN dashboard_session_index si ON si.session_id=s.id
      LEFT JOIN dashboard_summary_state st ON st.session_id=s.id LEFT JOIN dashboard_session_summaries p ON p.session_id=s.id
    WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?${sessionScope}`, args: [from, to, ...(request.gameId ? [request.gameId] : [])] }))[0] ?? {};
  const podiumRows = sqlRows(await client.execute({ sql: `SELECT COUNT(DISTINCT CASE WHEN r.finishing_position=1 THEN s.id END) firsts,
      COUNT(DISTINCT CASE WHEN r.finishing_position=2 THEN s.id END) seconds,
      COUNT(DISTINCT CASE WHEN r.finishing_position=3 THEN s.id END) thirds,COUNT(DISTINCT s.id) evidence FROM session_results r JOIN sessions s ON s.id=r.session_id
      WHERE s.ownership='mine'
        AND CAST(strftime('%s',s.created_at) AS INTEGER)*1000+CAST(substr(strftime('%f',s.created_at),4,3) AS INTEGER)>=?
        AND CAST(strftime('%s',s.created_at) AS INTEGER)*1000+CAST(substr(strftime('%f',s.created_at),4,3) AS INTEGER)<?
        AND lower(trim(s.session_type)) LIKE 'race%' AND r.outcome_status='confirmed' AND r.classification='finished'
        AND r.finishing_position>0 AND r.finishing_position=CAST(r.finishing_position AS INTEGER)${request.gameId ? " AND s.game_id=?" : ""}`,
    args: [from, to, ...(request.gameId ? [request.gameId] : [])] }))[0] ?? {};
  const mineSessions = n(coverage.mine_sessions), readySessions = n(coverage.ready_sessions);
  const sessionTypes: DashboardResponse["sessionTypes"] = { shares: (["practice", "qualifying", "race", "unknown"] as DashboardSessionType[]).map((kind) => ({ kind, seconds: 0, share: 0 })),
    totalSeconds: 0, unknownSeconds: 0, unknownShare: 0, sessionsWithDuration: 0, sessionsWithoutDuration: mineSessions, durationCoverage: "unavailable" };
  const first = n(podiumRows.firsts), second = n(podiumRows.seconds), third = n(podiumRows.thirds);
  const lengthOf = await referenceTrackLengths();
  const distances = sourceLaps.flatMap((row) => {
    const length = lengthOf(String(row.game_id) as GameId, row.track_id == null ? null : String(row.track_id));
    return length === null || n(row.lap_count) === 0 ? [] : [length * n(row.lap_count)];
  });
  const totalsOut: DashboardResponse["totals"] = { laps: n(totals.laps), positiveLaps: n(totals.positive_laps), validLaps: n(totals.valid_laps),
    drivenSeconds: n(totals.driven_seconds), validSeconds: n(totals.valid_seconds), bestLapSeconds: nullable(totals.best_lap_seconds),
    averageLapSeconds: n(totals.valid_laps) ? n(totals.valid_seconds) / n(totals.valid_laps) : null,
    tracks: tracks.length, cars: cars.length, sessions: n(totals.sessions),
    distanceMeters: distances.length ? distances.reduce((sum, meters) => sum + meters, 0) : null,
    newPersonalBests: await referenceNewPersonalBests(from, to, request.gameId) };
  const response: DashboardResponse = { request, revision: n(coverage.revision),
    coverage: { status: readySessions === mineSessions ? "complete" : "pending", metadataComplete: readySessions === mineSessions, mineSessions, readySessions, pendingSessions: mineSessions - readySessions },
    cards, totals: totalsOut, calendar: days, trackDistribution: trackTotal,
    favouriteTrack: favouriteTracks[0] ?? null, favouriteCar: favouriteCars[0] ?? null, consistency, sessionTypes,
    podiums: { total: first + second + third, first, second, third, available: n(podiumRows.evidence) > 0 },
    recentSessions, latestSession, latestRecapSessionId: latestSession?.id ?? null,
    activity: await referenceActivity(to, request.gameId),
    game: request.gameId ? {
      personalBests: await referencePersonalBests(request.gameId, lengthOf),
      cars: referenceCars(sourceLaps, totalsOut.drivenSeconds, lengthOf),
    } : null };
  return response;
}
