import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { findAcEvoFreeRoamRoute, timeAttackRouteFacts } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import {
  dashboardActivityDays,
  dashboardCarIdentity,
  dashboardTrackIdentity,
  selectDashboardTrackBests,
  type DashboardActivityDay,
  type DashboardEntityTotal,
  type DashboardRequest,
  type DashboardTrackBest,
} from "@raceiq/shared/racing/sessions/dashboard";
import { getTrackLengthMeters } from "../tracks/info";
import { DASHBOARD_PROCESSOR_VERSION } from "./dashboard-summary-queries";

type Row = Record<string, unknown>;
type SqlValue = string | number | null;
export type DashboardExecute = (statement: { sql: string; args?: SqlValue[] }) => { rows: Row[] };
export interface DashboardBounds { from: number; to: number }
interface MatchedRoute { route: NonNullable<DashboardEntityTotal["route"]>; lengthMeters: number }

const DAY_MS = 86_400_000;
export const PUBLISHED_SQL = `st.metadata_dirty=0 AND st.deleted=0
  AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
  AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision`;
const PACE_LAP_SQL = `l.is_valid=1 AND l.lap_time>0 AND l.lap_time<=${Number.MAX_VALUE}
  AND (l.classification IS NULL OR l.classification='pace')`;
export const FREE_ROAM_TRACK_IDS = AC_EVO_FREE_ROAM_MAPS.map((map) => map.id);
const FREE_ROAM_TRACKS_SQL = FREE_ROAM_TRACK_IDS.map(() => "?").join(",");
const ROUTE_LAP_SQL = "COALESCE(l.invalid_reason,'')!='incomplete'";

const text = (value: unknown): string | null => value == null ? null : String(value);
const nullableNumber = (value: unknown): number | null => value == null ? null : Number(value);

function matchRoute(map: string, routeId: string): MatchedRoute | null {
  const found = findAcEvoFreeRoamRoute(map, routeId);
  return found ? {
    route: { kind: found.kind, map, routeId: found.route.id, routeName: found.route.name },
    lengthMeters: timeAttackRouteFacts(found.route).lengthM,
  } : null;
}

interface HistoryEntity {
  gameId: GameId;
  trackId: string | null;
  carId: string | null;
  onRoute: boolean;
  match: MatchedRoute | null;
  seconds: number;
  best: number | null;
  priorBest: number | null;
  periodBest: number | null;
}
interface DashboardHistory {
  entities: HistoryEntity[];
  activity: DashboardActivityDay[];
  /** Sessions and free-roam run laps that hold the current best of their track or route and car. */
  personalBestSessions: ReadonlySet<number>;
  personalBestRunLaps: ReadonlySet<number>;
  trackLengthMeters: (gameId: GameId, trackId: string) => number | null;
}

type TrackLengths = Map<string, { published: number | null; measured: boolean }>;

function toHistoryEntity(row: Row): HistoryEntity {
  const onRoute = row.map != null;
  return {
    gameId: String(row.game_id) as GameId, trackId: text(row.track_id), carId: text(row.car_id),
    onRoute, match: onRoute ? matchRoute(String(row.map), String(row.route_id)) : null,
    seconds: Number(row.seconds), best: nullableNumber(row.best),
    priorBest: nullableNumber(row.prior_best), periodBest: nullableNumber(row.period_best),
  };
}

function addTrackLength(lengths: TrackLengths, trackKey: string, row: Row): void {
  const length = lengths.get(trackKey) ?? { published: null, measured: false };
  const published = nullableNumber(row.track_length_meters);
  if (published !== null) length.published = Math.max(length.published ?? 0, published);
  length.measured ||= Number(row.measured) === 1;
  lengths.set(trackKey, length);
}

function trackLengthReader(lengths: TrackLengths): DashboardHistory["trackLengthMeters"] {
  const resolved = new Map<string, number | null>();
  return (gameId, trackId) => {
    const key = dashboardTrackIdentity(gameId, trackId);
    if (!key) return null;
    const cached = resolved.get(key);
    if (cached !== undefined) return cached;
    const known = lengths.get(key);
    // Capture processing already falls back to the outline, so a measured session without a length means there is none.
    const length = known?.published ?? (known?.measured ? null : getTrackLengthMeters(gameId, trackId));
    const usable = length !== null && Number.isFinite(length) && length > 0 ? length : null;
    resolved.set(key, usable);
    return usable;
  };
}

/** All-time facts per game, track or free-roam route, and car, plus the activity days, from one scan of the owned sessions. */
export function readDashboardHistory(execute: DashboardExecute, request: DashboardRequest, bounds: DashboardBounds): DashboardHistory {
  const gameIds = request.gameId ? [request.gameId] : [...KNOWN_GAME_IDS];
  const gamesSql = gameIds.map(() => "?").join(",");
  const days = dashboardActivityDays(request.to);
  const firstDay = days[0]!;
  const activityFrom = Date.parse(firstDay), activityTo = activityFrom + days.length * DAY_MS;
  const endDay = new Date(activityTo).toISOString().slice(0, 10);
  const { rows } = execute({
    sql: `WITH scoped AS MATERIALIZED (
        SELECT si.session_id,si.created_at_ms,si.game_id,si.track_id,si.car_id,
          COALESCE(${PUBLISHED_SQL},0) published,
          COALESCE(${PUBLISHED_SQL} AND st.capture_dirty=0,0) measured,
          COALESCE(si.game_id='ac-evo' AND si.track_id IN (${FREE_ROAM_TRACKS_SQL}),0) free_roam,
          p.driven_seconds,CASE WHEN p.pace_laps>0 THEN p.best_lap_seconds END best_lap_seconds,
          p.first_lap_at_ms,p.last_lap_at_ms,p.track_length_meters
        FROM dashboard_history_session_index si
        LEFT JOIN dashboard_summary_state st ON st.session_id=si.session_id
        LEFT JOIN dashboard_session_summaries p ON p.session_id=si.session_id
        WHERE si.ownership='mine' AND si.game_id IN (${gamesSql})
      ), facts AS (
        SELECT s.game_id,s.track_id,s.car_id,NULL map,NULL route_id,s.driven_seconds seconds,s.best_lap_seconds best,
          CASE WHEN s.last_lap_at_ms<? THEN s.best_lap_seconds END prior_best,
          CASE WHEN s.first_lap_at_ms>=? AND s.last_lap_at_ms<? THEN s.best_lap_seconds END period_best,
          CASE WHEN s.measured=1 THEN s.track_length_meters END track_length_meters,s.measured,
          s.session_id,s.created_at_ms session_at_ms,NULL lap_id,NULL lap_at_ms
        FROM scoped s WHERE s.published=1 AND s.free_roam=0
        UNION ALL
        SELECT s.game_id,s.track_id,s.car_id,r.map,r.route_id,CASE WHEN l.lap_time>0 THEN l.lap_time ELSE 0 END,
          CASE WHEN ${PACE_LAP_SQL} THEN l.lap_time END,
          CASE WHEN ${PACE_LAP_SQL} AND l.created_at_ms<? THEN l.lap_time END,
          CASE WHEN ${PACE_LAP_SQL} AND l.created_at_ms>=? AND l.created_at_ms<? THEN l.lap_time END,
          CASE WHEN s.measured=1 THEN s.track_length_meters END,s.measured,
          s.session_id,s.created_at_ms,l.lap_id,l.created_at_ms
        FROM scoped s CROSS JOIN dashboard_history_lap_index l ON l.session_id=s.session_id
        LEFT JOIN time_attack_runs r ON s.free_roam=1 AND r.lap_id=l.lap_id AND ${ROUTE_LAP_SQL}
        WHERE s.published=0 OR s.free_roam=1
        UNION ALL
        SELECT s.game_id,s.track_id,s.car_id,NULL,NULL,0,NULL,
          CASE WHEN l.created_at_ms<? THEN l.lap_time END,
          CASE WHEN l.created_at_ms>=? AND l.created_at_ms<? THEN l.lap_time END,NULL,0,
          s.session_id,s.created_at_ms,l.lap_id,l.created_at_ms
        FROM scoped s CROSS JOIN dashboard_history_lap_index l ON l.session_id=s.session_id
        WHERE s.published=1 AND s.free_roam=0 AND ${PACE_LAP_SQL}
          AND ((s.first_lap_at_ms<? AND s.last_lap_at_ms>=?) OR (s.first_lap_at_ms<? AND s.last_lap_at_ms>=?))
      ), ranked AS (
        SELECT *,best IS NOT NULL AND ROW_NUMBER() OVER (PARTITION BY game_id,track_id,car_id,map,route_id
          ORDER BY best IS NULL,best,session_at_ms,session_id,lap_at_ms,lap_id)=1 holds_best
        FROM facts
      )
      SELECT 'entity' kind,NULL utc_day,game_id,track_id,car_id,map,route_id,SUM(seconds) seconds,MIN(best) best,
        MIN(prior_best) prior_best,MIN(period_best) period_best,MAX(track_length_meters) track_length_meters,MAX(measured) measured,
        MAX(CASE WHEN holds_best THEN session_id END) best_session_id,MAX(CASE WHEN holds_best THEN lap_id END) best_lap_id
      FROM ranked GROUP BY game_id,track_id,car_id,map,route_id
      UNION ALL
      SELECT 'day',a.utc_day,NULL,NULL,NULL,NULL,NULL,SUM(a.seconds),NULL,NULL,NULL,NULL,NULL,NULL,NULL FROM (
        SELECT d.utc_day,d.driven_seconds seconds FROM dashboard_session_days d
        WHERE d.game_id IN (${gamesSql}) AND d.utc_day>=? AND d.utc_day<?
          AND d.session_id IN (SELECT session_id FROM scoped WHERE published=1)
        UNION ALL
        SELECT date(l.created_at_ms/1000,'unixepoch'),l.lap_time
        FROM scoped s CROSS JOIN dashboard_history_lap_index l ON l.session_id=s.session_id
        WHERE s.published=0 AND l.lap_time>0 AND l.created_at_ms>=? AND l.created_at_ms<?
      ) a GROUP BY a.utc_day`,
    args: [
      ...FREE_ROAM_TRACK_IDS, ...gameIds,
      bounds.from, bounds.from, bounds.to,
      bounds.from, bounds.from, bounds.to,
      bounds.from, bounds.from, bounds.to, bounds.from, bounds.from, bounds.to, bounds.to,
      ...gameIds, firstDay, endDay, activityFrom, activityTo,
    ],
  });

  const secondsByDay = new Map<string, number>();
  const lengths: TrackLengths = new Map();
  const entities: HistoryEntity[] = [];
  const personalBestSessions = new Set<number>(), personalBestRunLaps = new Set<number>();
  for (const row of rows) {
    if (row.kind === "day") {
      secondsByDay.set(String(row.utc_day), Number(row.seconds));
      continue;
    }
    const entity = toHistoryEntity(row);
    entities.push(entity);
    const trackKey = dashboardTrackIdentity(entity.gameId, entity.trackId);
    if (!trackKey) continue;
    addTrackLength(lengths, trackKey, row);
    if (row.best_session_id == null || !dashboardCarIdentity(entity.gameId, entity.carId)) continue;
    if (entity.onRoute) personalBestRunLaps.add(Number(row.best_lap_id));
    else personalBestSessions.add(Number(row.best_session_id));
  }

  return {
    entities, personalBestSessions, personalBestRunLaps, trackLengthMeters: trackLengthReader(lengths),
    activity: days.map((day) => ({ day, drivenSeconds: secondsByDay.get(day) ?? 0 })),
  };
}

export function countNewPersonalBests({ entities }: DashboardHistory): number {
  return entities.filter((entity) => (!entity.onRoute || entity.match !== null)
    && dashboardTrackIdentity(entity.gameId, entity.trackId) !== null && dashboardCarIdentity(entity.gameId, entity.carId) !== null
    && entity.periodBest !== null && (entity.priorBest === null || entity.periodBest < entity.priorBest)).length;
}

export function readDashboardTrackBests(execute: DashboardExecute, history: DashboardHistory, gameId: GameId): DashboardTrackBest[] {
  const tracks = new Map<string, { identity: string; seconds: number; best: number | null; match: MatchedRoute | null; route: MatchedRoute["route"] | undefined }>();
  for (const entity of history.entities) {
    if (entity.gameId !== gameId || entity.trackId === null || dashboardTrackIdentity(gameId, entity.trackId) === null) continue;
    const key = JSON.stringify([entity.trackId, entity.match?.route.routeId ?? null]);
    const track = tracks.get(key) ?? { identity: entity.trackId, seconds: 0, best: null, match: entity.match, route: entity.match?.route };
    track.seconds += entity.seconds;
    if (entity.best !== null && (!entity.onRoute || entity.match)) track.best = Math.min(track.best ?? entity.best, entity.best);
    tracks.set(key, track);
  }
  const selected = selectDashboardTrackBests(tracks.values());
  if (selected.length === 0) return [];
  const { rows } = execute({
    sql: `WITH picks(slot,track_id,map,route_id,best) AS (VALUES ${selected.map(() => "(?,?,?,?,?)").join(",")})
      SELECT picks.slot,MIN(l.created_at_ms) set_at_ms FROM picks
      CROSS JOIN dashboard_history_session_index si ON si.game_id=? AND si.ownership='mine' AND si.track_id=picks.track_id
      CROSS JOIN dashboard_history_lap_index l ON l.session_id=si.session_id AND l.lap_time=picks.best
      LEFT JOIN time_attack_runs r ON r.lap_id=l.lap_id AND si.track_id IN (${FREE_ROAM_TRACKS_SQL}) AND ${ROUTE_LAP_SQL}
      WHERE ${PACE_LAP_SQL} AND ((picks.route_id IS NULL AND r.lap_id IS NULL) OR (r.map=picks.map AND r.route_id=picks.route_id))
      GROUP BY picks.slot`,
    args: [
      ...selected.flatMap((track, slot): SqlValue[] => [slot, track.identity, track.route?.map ?? null, track.route?.routeId ?? null, track.best]),
      gameId, ...FREE_ROAM_TRACK_IDS,
    ],
  });
  const setAt = new Map(rows.map((row) => [Number(row.slot), Number(row.set_at_ms)]));
  return selected.map((track, slot) => ({
    identity: track.identity, name: null, bestLapSeconds: track.best,
    setAt: new Date(setAt.get(slot)!).toISOString(),
    lengthMeters: track.match ? track.match.lengthMeters : history.trackLengthMeters(gameId, track.identity),
    ...(track.route ? { route: track.route } : {}),
  }));
}

interface DashboardLapGroup { gameId: GameId; trackId: string | null; carId: string | null; laps: number }
interface DashboardDistance { total: number | null; byCar: Map<string, number> }

/** Track length times laps for the interval's lap groups; free-roam laps count their route's length. */
export function measureDashboardDistance(
  execute: DashboardExecute, groups: readonly DashboardLapGroup[], bounds: DashboardBounds,
  trackLengthMeters: DashboardHistory["trackLengthMeters"],
): DashboardDistance {
  const distance: DashboardDistance = { total: null, byCar: new Map() };
  const add = (gameId: GameId, carId: string | null, laps: number, lengthMeters: number | null) => {
    if (laps <= 0 || lengthMeters === null) return;
    distance.total = (distance.total ?? 0) + laps * lengthMeters;
    const car = dashboardCarIdentity(gameId, carId);
    if (car) distance.byCar.set(car, (distance.byCar.get(car) ?? 0) + laps * lengthMeters);
  };
  const isFreeRoam = (group: DashboardLapGroup) => group.gameId === "ac-evo" && group.trackId !== null && FREE_ROAM_TRACK_IDS.includes(group.trackId);
  const groupKey = (trackId: string | null, carId: string | null) => JSON.stringify([trackId, dashboardCarIdentity("ac-evo", carId)]);
  const routeLaps = new Map<string, number>();
  if (groups.some(isFreeRoam)) {
    const { rows } = execute({
      sql: `SELECT si.track_id,si.car_id,r.map,r.route_id,COUNT(*) laps
        FROM time_attack_runs r JOIN dashboard_history_lap_index l ON l.lap_id=r.lap_id JOIN dashboard_history_session_index si ON si.session_id=l.session_id
        WHERE si.ownership='mine' AND si.game_id='ac-evo' AND si.track_id IN (${FREE_ROAM_TRACKS_SQL})
          AND l.created_at_ms>=? AND l.created_at_ms<? AND ${ROUTE_LAP_SQL}
        GROUP BY si.track_id,si.car_id,r.map,r.route_id`,
      args: [...FREE_ROAM_TRACK_IDS, bounds.from, bounds.to],
    });
    for (const row of rows) {
      const match = matchRoute(String(row.map), String(row.route_id));
      if (!match) continue;
      const laps = Number(row.laps), carId = text(row.car_id), key = groupKey(text(row.track_id), carId);
      routeLaps.set(key, (routeLaps.get(key) ?? 0) + laps);
      add("ac-evo", carId, laps, match.lengthMeters);
    }
  }
  for (const group of groups) {
    if (group.trackId === null) continue;
    const onRoutes = isFreeRoam(group) ? routeLaps.get(groupKey(group.trackId, group.carId)) ?? 0 : 0;
    if (group.laps - onRoutes <= 0) continue;
    add(group.gameId, group.carId, group.laps - onRoutes, trackLengthMeters(group.gameId, group.trackId));
  }
  return distance;
}
