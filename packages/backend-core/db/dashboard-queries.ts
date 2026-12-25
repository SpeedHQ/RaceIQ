import Database from "libsql";
import { DASHBOARD_PROCESSOR_VERSION } from "./dashboard-summary-queries";
import { countNewPersonalBests, measureDashboardDistance, readDashboardHistory, readDashboardTrackBests, FREE_ROAM_TRACK_IDS, PUBLISHED_SQL, type DashboardBounds, type DashboardExecute } from "./dashboard-history-queries";
import { DB_PATH, readClient } from "@raceiq/db";
import type { DriverProfileCareer } from "@raceiq/shared/racing/driver-profile/overview";
import { registerProcessDisposer } from "../runtime/process-disposers";
import { classifySessionType, dashboardActivityDays, dashboardCarIdentity, dashboardInstant, dashboardTrackIdentity, selectDashboardCarTotals, validateDashboardRequest } from "@raceiq/shared/racing/sessions/dashboard";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import type { DashboardRequest, DashboardResponse, DashboardMetricTotals, DashboardCardTotal, DashboardCarTotal, DashboardCalendarBucket, DashboardEntityTotal, DashboardFavourite, DashboardRecentSession, DashboardSessionLap, DashboardSessionType } from "@raceiq/shared/racing/sessions/dashboard";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { findAcEvoFreeRoamRoute, runSectorTimes, timeAttackRouteFacts } from "@raceiq/game-ac-evo-metadata/racing/free-roam/time-attacks";
import { dashboardLapAttribution, dashboardHasSelfStint, dashboardDurationAttribution } from "@raceiq/shared/dashboard-input";

const DAY_MS = 86_400_000;
const BUCKET_MS = 900_000;
const MAX_FALLBACK_SESSIONS = 128;
// shortcut: cap synchronous raw attribution at 32,768 laps; move larger exact-edge reads off main if needed.
const MAX_FALLBACK_LAPS = MAX_FALLBACK_SESSIONS * 256;
type Row = Record<string, unknown>;

const n = (value: unknown): number => Number(value ?? 0);
const nullableNumber = (value: unknown): number | null => value == null ? null : Number(value);
const instant = (value: string): number => Date.parse(value);
export interface DashboardRankingFacts {
  seconds: number;
  laps: number;
  gameId: string;
  identity: string;
}

/** Shared favourite order: accumulated seconds, then laps, then stable identity. */
export function compareDashboardRanking(left: DashboardRankingFacts, right: DashboardRankingFacts): number {
  return right.seconds - left.seconds || right.laps - left.laps
    || left.gameId.localeCompare(right.gameId) || left.identity.localeCompare(right.identity);
}
const PERSONAL_SESSION_SQL = `s.ownership='mine' AND s.cloud_import_origin IS NULL AND s.cloud_import_lap_id IS NULL
          AND (s.owner_user_id IS NULL OR s.owner_user_id=(SELECT online_user_id FROM main.local_account_owner WHERE id=1))`;

/**
 * Fills the all-time inputs of the dashboard history. Published summaries already hold only the driver's own laps,
 * so laps are classified only where the history reads them: unpublished sessions, free roam, sessions that
 * straddle a period edge, and the laps that hold a session's best.
 */
function selectPersonalHistory(database: InstanceType<typeof Database>, bounds: DashboardBounds): void {
  database.exec("DELETE FROM temp.dashboard_history_laps; DELETE FROM temp.dashboard_history_sessions;");
  database.prepare(`INSERT INTO temp.dashboard_history_sessions SELECT s.id FROM main.sessions s WHERE ${PERSONAL_SESSION_SQL}`).run();
  const candidates = database.prepare(`SELECT l.id,l.driver_attribution_stints,s.driver_attribution_stints session_stints,
      l.source_clock_domain,l.source_lap_start_ms,l.source_lap_end_ms
    FROM temp.dashboard_history_sessions hs
    JOIN main.sessions s ON s.id=hs.session_id
    JOIN main.laps l ON l.session_id=s.id
    LEFT JOIN main.dashboard_summary_state st ON st.session_id=s.id
    LEFT JOIN main.dashboard_session_summaries p ON p.session_id=s.id
    WHERE NOT COALESCE(${PUBLISHED_SQL},0) OR l.lap_time=p.best_lap_seconds
      OR (s.game_id='ac-evo' AND s.track_id IN (${FREE_ROAM_TRACK_IDS.map(() => "?").join(",")}))
      OR (p.first_lap_at_ms<? AND p.last_lap_at_ms>=?) OR (p.first_lap_at_ms<? AND p.last_lap_at_ms>=?)
    ORDER BY COALESCE(${PUBLISHED_SQL},0) DESC,l.id DESC LIMIT ?`)
    .all(...FREE_ROAM_TRACK_IDS, bounds.from, bounds.from, bounds.to, bounds.to, MAX_FALLBACK_LAPS) as Row[];
  const insertLap = database.prepare("INSERT INTO temp.dashboard_history_laps VALUES (?)");
  for (const lap of candidates) {
    if (dashboardLapAttribution(lap.driver_attribution_stints, lap.session_stints,
      lap.source_clock_domain, lap.source_lap_start_ms, lap.source_lap_end_ms) === "Self") insertLap.run(n(lap.id));
  }
  const withoutOwnLaps = database.prepare(`SELECT s.id,s.driver_attribution_stints,p.duration_attribution_json
    FROM temp.dashboard_history_sessions hs
    JOIN main.sessions s ON s.id=hs.session_id
    LEFT JOIN main.dashboard_summary_state st ON st.session_id=s.id
    LEFT JOIN main.dashboard_session_summaries p ON p.session_id=s.id
    WHERE NOT COALESCE(${PUBLISHED_SQL} AND p.lap_count>0,0)
      AND NOT EXISTS(SELECT 1 FROM main.laps l JOIN temp.dashboard_history_laps hl ON hl.lap_id=l.id WHERE l.session_id=s.id)`)
    .all() as Row[];
  const removeSession = database.prepare("DELETE FROM temp.dashboard_history_sessions WHERE session_id=?");
  for (const row of withoutOwnLaps) {
    const duration = dashboardDurationAttribution(row.duration_attribution_json);
    if (!(duration?.selfObserved && duration.coverage !== "unavailable")
      && !dashboardHasSelfStint(row.driver_attribution_stints)) removeSession.run(n(row.id));
  }
}
let dashboardDatabase: InstanceType<typeof Database> | null = null;

function getDashboardDatabase(): InstanceType<typeof Database> {
  if (process.env.DB_IN_MEMORY === "1") {
    throw new Error("Dashboard reads require a file-backed SQLite database; DB_IN_MEMORY=1 is unsupported");
  }
  if (!dashboardDatabase) {
    dashboardDatabase = new Database(DB_PATH, { readonly: true });
    dashboardDatabase.exec("PRAGMA busy_timeout=5000");
    // libSQL does not implement JavaScript SQL functions. Populate connection-local
    // inputs with the shared attribution classifiers inside each read snapshot.
    dashboardDatabase.exec(`
      CREATE TEMP TABLE dashboard_personal_sessions (
        session_id INTEGER PRIMARY KEY,
        personal_duration REAL,
        personal_duration_coverage TEXT NOT NULL,
        personal_session_type TEXT NOT NULL
      );
      CREATE TEMP TABLE dashboard_personal_laps (lap_id INTEGER PRIMARY KEY);
      CREATE TEMP VIEW dashboard_session_index AS
        SELECT si.*, ps.personal_duration, ps.personal_duration_coverage, ps.personal_session_type
        FROM main.dashboard_session_index si
        JOIN dashboard_personal_sessions ps ON ps.session_id=si.session_id;
      CREATE TEMP VIEW dashboard_lap_index AS
        SELECT di.* FROM main.dashboard_lap_index di
        JOIN dashboard_personal_laps pl ON pl.lap_id=di.lap_id;
      CREATE TEMP TABLE dashboard_history_sessions (session_id INTEGER PRIMARY KEY);
      CREATE TEMP TABLE dashboard_history_laps (lap_id INTEGER PRIMARY KEY);
      CREATE TEMP VIEW dashboard_history_session_index AS
        SELECT si.* FROM main.dashboard_session_index si
        JOIN dashboard_history_sessions hs ON hs.session_id=si.session_id;
      CREATE TEMP VIEW dashboard_history_lap_index AS
        SELECT di.* FROM main.dashboard_lap_index di
        JOIN dashboard_history_laps hl ON hl.lap_id=di.lap_id;
    `);
  }
  return dashboardDatabase;
}

export function closeDashboardReadDatabase(): void {
  dashboardDatabase?.close();
  dashboardDatabase = null;
}
registerProcessDisposer(closeDashboardReadDatabase);
type DashboardQueryObserver = (sql: string, args: (string | number | null)[], rows: unknown[], elapsedMs: number) => void;
let dashboardQueryObserver: DashboardQueryObserver | undefined;

export function setDashboardQueryObserver(observer?: DashboardQueryObserver): void {
  dashboardQueryObserver = observer;
}

export interface DashboardReadCoverage {
  status: "complete" | "pending" | "unavailable";
  metadataComplete: boolean;
  mineSessions: number;
  readySessions: number;
  pendingSessions: number;
}

function assertRequest(request: DashboardRequest): { from: number; to: number } {
  if (!validateDashboardRequest(request)) throw new RangeError("Invalid dashboard request");
  return { from: instant(request.from), to: instant(request.to) };
}
function scope(gameId: GameId | undefined, alias = "") {
  const prefix = alias ? `${alias}.` : "";
  return { predicate: gameId ? ` AND ${prefix}game_id=?` : "", args: gameId ? [gameId] : [] };
}


function emptyDashboard(request: DashboardRequest, coverage: DashboardReadCoverage): DashboardResponse {
  const cards = Object.fromEntries(KNOWN_GAME_IDS.map((gameId) => [gameId, { laps: 0, drivenSeconds: 0 }])) as Record<GameId, DashboardCardTotal>;
  const totals: DashboardMetricTotals = {
    laps: 0, positiveLaps: 0, validLaps: 0, drivenSeconds: 0, validSeconds: 0,
    bestLapSeconds: null, averageLapSeconds: null, tracks: 0, cars: 0, sessions: 0,
    distanceMeters: null, newPersonalBests: 0,
  };
  const start = Date.parse(request.from), end = Date.parse(request.to);
  const firstDate = new Date(Math.floor(start / DAY_MS) * DAY_MS);
  const dayCount = Math.ceil((end - firstDate.getTime()) / DAY_MS);
  const calendar: DashboardCalendarBucket[] = [];
  for (let index = 0; index < dayCount && index < 367; index++) {
    const dayDate = new Date(firstDate.getTime() + index * DAY_MS);
    const day = dayDate.toISOString().slice(0, 10);
    const from = Math.max(start, dayDate.getTime());
    const to = Math.min(end, dayDate.getTime() + DAY_MS);
    calendar.push({ day, from: new Date(from).toISOString(), to: new Date(to).toISOString(), validLaps: 0,
      positiveLaps: 0, cleanRate: null, drivenSeconds: 0, podiums: 0 });
  }
  return {
    request, revision: 0,
    coverage: { ...coverage, status: coverage.status === "complete" ? "complete" : coverage.status },
    cards, totals, calendar,
    trackDistribution: { totalSeconds: 0, topFive: [], othersSeconds: 0, othersShare: 0, othersCount: 0 },
    favouriteTrack: null, favouriteCar: null,
    consistency: { sessions: 0, averageStandardDeviation: null, deviations: Array(7).fill(0) },
    sessionTypes: { shares: (["practice", "qualifying", "race", "unknown"] as DashboardSessionType[]).map((kind) => ({ kind, seconds: 0, share: 0 })),
      totalSeconds: 0, unknownSeconds: 0, unknownShare: 0, sessionsWithDuration: 0, sessionsWithoutDuration: 0, durationCoverage: "unavailable" },
    podiums: { total: 0, first: 0, second: 0, third: 0, available: false },
    recentSessions: [], latestSession: null, latestRecapSessionId: null,
    activity: dashboardActivityDays(request.to).map((day) => ({ day, drivenSeconds: 0 })),
    game: request.gameId ? { personalBests: [], cars: [] } : null,
  };
}

/** JSON built by the recent sessions statement, reduced to the laps the driver drove. */
function parseTimedLaps(json: unknown, sessionStints: unknown): DashboardSessionLap[] {
  return (JSON.parse(String(json)) as [number, number, unknown, unknown, unknown, unknown][])
    .filter(([, , lapStints, domain, start, end]) => dashboardLapAttribution(lapStints, sessionStints, domain, start, end) === "Self")
    .map(([seconds, isValid]) => ({ seconds, isValid: isValid === 1 }));
}

function readFreeRoamRuns(execute: DashboardExecute, visits: ReadonlyMap<number, DashboardRecentSession>, personalBestRunLaps: ReadonlySet<number>): DashboardRecentSession[] {
  if (visits.size === 0) return [];
  const { rows } = execute({
    sql: `SELECT l.id,l.session_id,l.lap_time,l.is_valid,l.created_at,r.map,r.route_id,r.splits_ms
              FROM time_attack_runs r JOIN laps l ON l.id=r.lap_id
              JOIN dashboard_history_laps hl ON hl.lap_id=l.id
              WHERE l.session_id IN (${[...visits.keys()].map(() => "?").join(",")})`,
    args: [...visits.keys()],
  });
  return rows.flatMap((row): DashboardRecentSession[] => {
    const map = String(row.map), routeId = String(row.route_id);
    const found = findAcEvoFreeRoamRoute(map, routeId);
    if (!found) return [];
    const lapId = n(row.id), lapTime = n(row.lap_time), isValid = Boolean(n(row.is_valid));
    return [{
      ...visits.get(n(row.session_id))!,
      createdAt: new Date(dashboardInstant(String(row.created_at))).toISOString(),
      lapCount: 1,
      laps: [{ seconds: lapTime, isValid }],
      bestLapSeconds: isValid ? lapTime : null,
      isPersonalBest: personalBestRunLaps.has(lapId),
      run: {
        kind: found.kind, map, routeId, routeName: found.route.name, lapId, lapTime, isValid,
        // Stored JSON written by insertTimeAttackRun.
        sectorTimes: runSectorTimes(found.route, JSON.parse(String(row.splits_ms)), Math.round(lapTime * 1000)),
        distanceM: timeAttackRouteFacts(found.route).lengthM,
      },
    }];
  });
}

/**
 * Bounded dashboard read model entry point. One read transaction gives every
 * widget the same source/summary snapshot; aggregates stay in SQLite.
 */
export async function getDashboard(request: DashboardRequest): Promise<DashboardResponse> {
  const bounds = assertRequest(request);
  const database = getDashboardDatabase();
  const tx = {
    execute: <T extends Row = Row>({ sql, args = [] }: { sql: string; args?: (string | number | null)[] }): { rows: T[] } => {
      if (!dashboardQueryObserver) return { rows: database.prepare(sql).all(...args) as T[] };
      const started = performance.now();
      const rows = database.prepare(sql).all(...args) as T[];
      dashboardQueryObserver(sql, args, rows, performance.now() - started);
      return { rows };
    },
  };
  return database.transaction(() => {
    database.exec("DELETE FROM temp.dashboard_personal_laps; DELETE FROM temp.dashboard_personal_sessions;");
    const sourceSessions = tx.execute({
      sql: `SELECT s.id,s.driver_attribution_stints,p.duration_attribution_json,p.session_type,p.lap_count,
          st.metadata_dirty,st.deleted,st.processor_version,p.processor_version summary_processor_version,
          st.source_revision,st.published_revision,p.source_revision summary_source_revision
        FROM main.dashboard_session_index si JOIN main.sessions s ON s.id=si.session_id
        LEFT JOIN main.dashboard_session_summaries p ON p.session_id=s.id
        LEFT JOIN main.dashboard_summary_state st ON st.session_id=s.id
        WHERE ${PERSONAL_SESSION_SQL}
          AND ((si.created_at_ms>=? AND si.created_at_ms<?)
            OR EXISTS(SELECT 1 FROM main.dashboard_lap_index l
              WHERE l.session_id=s.id AND l.created_at_ms>=? AND l.created_at_ms<?))`,
      args: [bounds.from, bounds.to, bounds.from, bounds.to],
    });
    const insertSession = database.prepare("INSERT INTO temp.dashboard_personal_sessions VALUES (?,?,?,?)");
    let remainingSourceLaps = MAX_FALLBACK_LAPS;
    for (const row of sourceSessions.rows) {
      const duration = dashboardDurationAttribution(row.duration_attribution_json);
      const personalDuration = duration?.selfObserved && duration.coverage !== "unavailable" ? duration.selfSeconds : null;
      const current = row.metadata_dirty === 0 && row.deleted === 0
        && row.processor_version === DASHBOARD_PROCESSOR_VERSION && row.summary_processor_version === DASHBOARD_PROCESSOR_VERSION
        && row.published_revision === row.source_revision && row.summary_source_revision === row.source_revision;
      let eligible = (current && n(row.lap_count) > 0) || personalDuration !== null
        || dashboardHasSelfStint(row.driver_attribution_stints);
      let lastLapId = 0;
      while (!eligible && !current) {
        const page = tx.execute({
          sql: `SELECT id,driver_attribution_stints,source_clock_domain,source_lap_start_ms,source_lap_end_ms
            FROM main.laps WHERE session_id=? AND id>? ORDER BY id LIMIT ?`,
          args: [n(row.id), lastLapId, Math.min(256, remainingSourceLaps + 1)],
        }).rows;
        if (page.length > remainingSourceLaps) return emptyDashboard(request, {
          status: "pending", metadataComplete: false, mineSessions: 0, readySessions: 0, pendingSessions: 0,
        });
        remainingSourceLaps -= page.length;
        if (!page.length) break;
        lastLapId = n(page[page.length - 1]!.id);
        eligible = page.some((lap) => dashboardLapAttribution(lap.driver_attribution_stints, row.driver_attribution_stints,
          lap.source_clock_domain, lap.source_lap_start_ms, lap.source_lap_end_ms) === "Self");
      }
      if (eligible) insertSession.run(n(row.id), personalDuration, duration?.coverage ?? "unavailable",
        classifySessionType(row.session_type == null ? null : String(row.session_type)));
    }
    const filter = scope(request.gameId, "si");
    const coverageResult = tx.execute({
      sql: `SELECT COUNT(*) AS mine_sessions,MAX(st.source_revision) AS revision,
        SUM(CASE WHEN st.session_id IS NOT NULL AND st.metadata_dirty=0
          AND st.deleted=0 AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION}
          AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
          AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision THEN 1 ELSE 0 END) AS ready_sessions,
        SUM(CASE WHEN st.capture_dirty!=0 THEN 1 ELSE 0 END) AS pending_capture
        FROM dashboard_session_index si LEFT JOIN dashboard_summary_state st ON st.session_id=si.session_id
        LEFT JOIN dashboard_session_summaries p ON p.session_id=si.session_id
        WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?${filter.predicate}`,
      args: [bounds.from, bounds.to, ...filter.args],
    });
    const coverageRow = coverageResult.rows[0];
    const mineSessions = n(coverageRow?.mine_sessions), readySessions = n(coverageRow?.ready_sessions);
    const dirtyResult = tx.execute({
      sql: `SELECT candidate.session_id FROM (
          SELECT st.session_id FROM dashboard_summary_state st
          LEFT JOIN dashboard_session_summaries p ON p.session_id=st.session_id
          LEFT JOIN main.dashboard_session_index si ON si.session_id=st.session_id
          WHERE (st.metadata_dirty!=0 OR st.deleted!=0
            OR COALESCE(st.processor_version,-1)!=${DASHBOARD_PROCESSOR_VERSION}
            OR COALESCE(p.processor_version,-1)!=${DASHBOARD_PROCESSOR_VERSION}
            OR st.published_revision!=st.source_revision OR p.session_id IS NULL
            OR p.source_revision!=st.source_revision)
            AND (EXISTS(SELECT 1 FROM dashboard_personal_sessions ps WHERE ps.session_id=st.session_id)
              OR COALESCE(p.lap_count,0)>0)
            AND ((si.created_at_ms>=? AND si.created_at_ms<?${request.gameId ? " AND si.game_id=?" : ""})
              OR EXISTS(SELECT 1 FROM dashboard_session_days old WHERE old.session_id=st.session_id AND old.utc_day>=? AND old.utc_day<?)
              OR EXISTS(SELECT 1 FROM main.dashboard_lap_index l
                WHERE l.session_id=st.session_id AND l.created_at_ms>=? AND l.created_at_ms<?)
              OR EXISTS(SELECT 1 FROM dashboard_session_time_buckets old WHERE old.session_id=st.session_id
                AND old.bucket_start_ms+${BUCKET_MS}>? AND old.bucket_start_ms<?))
          UNION
          SELECT si.session_id FROM dashboard_session_index si
          LEFT JOIN dashboard_summary_state st ON st.session_id=si.session_id
          LEFT JOIN dashboard_session_summaries p ON p.session_id=si.session_id
          WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?${request.gameId ? " AND si.game_id=?" : ""}
            AND (st.session_id IS NULL OR p.session_id IS NULL)
        ) candidate ORDER BY candidate.session_id LIMIT ?`,
      args: [
        bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : []),
        new Date(bounds.from).toISOString().slice(0, 10), new Date(bounds.to).toISOString().slice(0, 10), bounds.from, bounds.to,
        bounds.from, bounds.to,
        bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : []), MAX_FALLBACK_SESSIONS + 1,
      ],
    });
    const dirtyIds = dirtyResult.rows.map((row) => n(row.session_id));
    const pending = dirtyIds.length > 0 || readySessions < mineSessions
      || n(coverageRow?.pending_capture) > 0;
    const response = emptyDashboard(request, {
      status: pending ? "pending" : "complete", metadataComplete: true,
      mineSessions, readySessions, pendingSessions: mineSessions - readySessions,
    });
    response.revision = n(coverageRow?.revision);
    if (dirtyIds.length > MAX_FALLBACK_SESSIONS) {
      response.coverage.metadataComplete = false;
      return response;
    }

    // Read older complete UTC months, then remaining interior UTC days.
    // Reconcile stale sessions once across both grains and add exact edges.
    const firstFullDayMs = Math.ceil(bounds.from / DAY_MS) * DAY_MS;
    const endFullDayMs = Math.floor(bounds.to / DAY_MS) * DAY_MS;
    const firstFullDay = new Date(firstFullDayMs).toISOString().slice(0, 10);
    const endFullDay = new Date(endFullDayMs).toISOString().slice(0, 10);
    const firstMonthDate = new Date(firstFullDayMs);
    firstMonthDate.setUTCMonth(firstMonthDate.getUTCMonth() + (firstMonthDate.getUTCDate() === 1 ? 0 : 1), 1);
    const recentCutoff = new Date(Math.max(Date.now(), bounds.to) - 30 * DAY_MS);
    recentCutoff.setUTCDate(1);
    recentCutoff.setUTCHours(0, 0, 0, 0);
    const endMonthDate = new Date(endFullDayMs);
    endMonthDate.setUTCDate(1);
    // Historical whole months use monthly grain too, but cannot escape the requested interval.
    endMonthDate.setTime(Math.max(firstMonthDate.getTime(), Math.min(endMonthDate.getTime(), recentCutoff.getTime())));
    const firstMonth = firstMonthDate.toISOString().slice(0, 7);
    const endMonth = endMonthDate.toISOString().slice(0, 7);
    const firstMonthDay = `${firstMonth}-01`;
    const endMonthDay = `${endMonth}-01`;
    const firstDailyEnd = firstMonthDay < endFullDay ? firstMonthDay : endFullDay;
    const lastDailyStart = endMonthDay > firstFullDay ? endMonthDay : firstFullDay;
    const dirtyBindings = dirtyIds.slice(0, MAX_FALLBACK_SESSIONS);
    const dirtyIn = dirtyBindings.length ? dirtyBindings.map(() => "?").join(",") : "NULL";
    const dirtyCte = dirtyBindings.length ? `VALUES ${dirtyBindings.map(() => "(?)").join(",")}` : "SELECT NULL WHERE 0";
    const sourceLaps = tx.execute({
      sql: `SELECT l.id,l.driver_attribution_stints,s.driver_attribution_stints session_stints,
          l.source_clock_domain,l.source_lap_start_ms,l.source_lap_end_ms
        FROM main.dashboard_lap_index di JOIN main.laps l ON l.id=di.lap_id
        JOIN main.sessions s ON s.id=l.session_id
        JOIN dashboard_personal_sessions ps ON ps.session_id=s.id
        LEFT JOIN main.dashboard_session_summaries p ON p.session_id=s.id
        WHERE l.session_id IN (${dirtyIn})
          OR (di.created_at_ms>=? AND di.created_at_ms<? AND
            (di.created_at_ms<? OR di.created_at_ms>=? OR di.created_at_ms<? OR di.created_at_ms>=?
              OR p.first_lap_at_ms<? OR p.last_lap_at_ms>=?)) LIMIT ?`,
      args: [...dirtyBindings, bounds.from, bounds.to, firstFullDayMs, endFullDayMs,
        Math.ceil(bounds.from / BUCKET_MS) * BUCKET_MS, Math.floor(bounds.to / BUCKET_MS) * BUCKET_MS,
        bounds.from, bounds.to, remainingSourceLaps + 1],
    });
    if (sourceLaps.rows.length > remainingSourceLaps) {
      response.coverage.status = "pending";
      response.coverage.metadataComplete = false;
      return response;
    }
    const insertLap = database.prepare("INSERT INTO temp.dashboard_personal_laps VALUES (?)");
    for (const lap of sourceLaps.rows) {
      if (dashboardLapAttribution(lap.driver_attribution_stints, lap.session_stints,
        lap.source_clock_domain, lap.source_lap_start_ms, lap.source_lap_end_ms) === "Self") insertLap.run(n(lap.id));
    }
    const needsDaySource = dirtyBindings.length > 0 || bounds.from !== firstFullDayMs || bounds.to !== endFullDayMs;
    const entityResult = tx.execute({
      sql: `WITH dirty(session_id) AS (${dirtyCte}),
        daily_entities AS (
          SELECT * FROM dashboard_day_entities WHERE utc_day>=? AND utc_day<?
          UNION ALL
          SELECT * FROM dashboard_day_entities WHERE utc_day>=? AND utc_day<?
        ),
        day_rollup AS (
          SELECT m.utc_month||'-01' utc_day,m.game_id,m.car_key,m.track_key,m.lap_count,m.positive_laps,m.valid_laps,m.pace_laps,
            m.driven_seconds,m.valid_seconds,m.pace_seconds,m.favourite_laps,m.favourite_seconds,m.distance_laps,m.distance_meters,
            m.podium_first,m.podium_second,m.podium_third,0 podium_evidence
          FROM dashboard_month_entities m WHERE m.utc_month>=? AND m.utc_month<?
          UNION ALL
          SELECT d.utc_day,d.game_id,d.car_key,d.track_key,d.lap_count,d.positive_laps,d.valid_laps,d.pace_laps,
            d.driven_seconds,d.valid_seconds,d.pace_seconds,d.favourite_laps,d.favourite_seconds,d.distance_laps,d.distance_meters,
            d.podium_first,d.podium_second,d.podium_third,0 podium_evidence
          FROM daily_entities d
          UNION ALL
          SELECT old.utc_day,old.game_id,old.car_key,old.track_key,-old.lap_count,-old.positive_laps,-old.valid_laps,-old.pace_laps,
            -old.driven_seconds,-old.valid_seconds,-old.pace_seconds,-old.favourite_laps,-old.favourite_seconds,-old.distance_laps,
            -COALESCE(old.distance_meters,0),-old.podium_first,-old.podium_second,-old.podium_third,0 podium_evidence
          FROM dashboard_session_days old JOIN dirty x ON x.session_id=old.session_id
          WHERE old.utc_day>=? AND old.utc_day<?
        ), current_source AS (
          SELECT date(l.created_at_ms/1000,'unixepoch') utc_day,si.game_id,
            CASE WHEN si.car_id IS NULL OR si.car_id IN ('','-1') THEN '' ELSE json_array(si.game_id,si.car_id) END car_key,
            CASE WHEN si.track_id IS NULL OR si.track_id IN ('','-1') THEN '' ELSE json_array(si.game_id,si.track_id) END track_key,
            COUNT(*) lap_count,SUM(l.lap_time>0) positive_laps,SUM(l.is_valid=1 AND l.lap_time>0) valid_laps,
            SUM(l.is_valid=1 AND l.lap_time>0 AND l.lap_time<=${Number.MAX_VALUE} AND (l.classification IS NULL OR l.classification='pace')) pace_laps,
            SUM(CASE WHEN l.lap_time>0 THEN l.lap_time ELSE 0 END) driven_seconds,
            SUM(CASE WHEN l.is_valid=1 AND l.lap_time>0 THEN l.lap_time ELSE 0 END) valid_seconds,
            SUM(CASE WHEN l.is_valid=1 AND l.lap_time>0 AND l.lap_time<=${Number.MAX_VALUE} AND (l.classification IS NULL OR l.classification='pace') THEN l.lap_time ELSE 0 END) pace_seconds,
            SUM(l.lap_time>0 AND COALESCE(l.invalid_reason,'')!='incomplete') favourite_laps,
            SUM(CASE WHEN l.lap_time>0 AND COALESCE(l.invalid_reason,'')!='incomplete' THEN l.lap_time ELSE 0 END) favourite_seconds,
            SUM(l.lap_time>0 AND COALESCE(l.invalid_reason,'')!='incomplete' AND p.track_length_meters>0
              AND st.metadata_dirty=0 AND st.capture_dirty=0 AND st.deleted=0
              AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
              AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision) distance_laps,
            SUM(CASE WHEN l.lap_time>0 AND COALESCE(l.invalid_reason,'')!='incomplete'
              AND st.metadata_dirty=0 AND st.capture_dirty=0 AND st.deleted=0
              AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
              AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision
              THEN COALESCE(p.track_length_meters,0) ELSE 0 END) distance_meters,
            0 podium_first,0 podium_second,0 podium_third,0 podium_evidence
          FROM dashboard_lap_index l JOIN dashboard_session_index si ON si.session_id=l.session_id
          LEFT JOIN dashboard_session_summaries p ON p.session_id=si.session_id
          LEFT JOIN dashboard_summary_state st ON st.session_id=si.session_id
          WHERE ${needsDaySource ? "" : "0 AND "}si.ownership='mine' AND l.created_at_ms>=? AND l.created_at_ms<?
            AND (l.created_at_ms<? OR l.created_at_ms>=? OR l.session_id IN (${dirtyIn}))
          GROUP BY utc_day,si.game_id,track_key,car_key
        ), current_results AS (
          SELECT date(si.created_at_ms/1000,'unixepoch') utc_day,si.game_id,
            CASE WHEN si.car_id IS NULL OR si.car_id IN ('','-1') THEN '' ELSE json_array(si.game_id,si.car_id) END car_key,
            CASE WHEN si.track_id IS NULL OR si.track_id IN ('','-1') THEN '' ELSE json_array(si.game_id,si.track_id) END track_key,
            0 lap_count,0 positive_laps,0 valid_laps,0 pace_laps,0 driven_seconds,0 valid_seconds,0 pace_seconds,
            0 favourite_laps,0 favourite_seconds,0 distance_laps,0 distance_meters,
            SUM(r.finishing_position=1) podium_first,SUM(r.finishing_position=2) podium_second,SUM(r.finishing_position=3) podium_third,0 podium_evidence
          FROM session_results r JOIN dashboard_session_index si ON si.session_id=r.session_id
          WHERE ${needsDaySource ? "" : "0 AND "}si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?
            AND (si.session_id IN (${dirtyIn}) OR si.created_at_ms<? OR si.created_at_ms>=?)
            AND lower(trim(si.session_type)) LIKE 'race%' AND r.outcome_status='confirmed' AND r.classification='finished'
            AND r.finishing_position>0 AND r.finishing_position=CAST(r.finishing_position AS INTEGER)
          GROUP BY si.session_id
        ), result_evidence AS (
          SELECT date(si.created_at_ms/1000,'unixepoch') utc_day,si.game_id,p.car_key,p.track_key,
            0 lap_count,0 positive_laps,0 valid_laps,0 pace_laps,0 driven_seconds,0 valid_seconds,0 pace_seconds,
            0 favourite_laps,0 favourite_seconds,0 distance_laps,0 distance_meters,
            0 podium_first,0 podium_second,0 podium_third,COUNT(DISTINCT si.session_id) podium_evidence
          FROM session_results r JOIN dashboard_session_index si ON si.session_id=r.session_id
          JOIN dashboard_session_summaries p ON p.session_id=si.session_id
          JOIN dashboard_summary_state st ON st.session_id=si.session_id
          WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?
            AND st.metadata_dirty=0 AND st.capture_dirty=0 AND st.deleted=0
            AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
            AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision
            AND lower(trim(si.session_type)) LIKE 'race%' AND r.outcome_status='confirmed' AND r.classification='finished'
            AND r.finishing_position>0 AND r.finishing_position=CAST(r.finishing_position AS INTEGER)${request.gameId ? " AND si.game_id=?" : ""}
          GROUP BY utc_day,si.game_id,p.car_key,p.track_key
        )
        SELECT f.game_id,f.car_key,f.track_key,SUM(f.lap_count) lap_count,SUM(f.positive_laps) positive_laps,
          SUM(f.valid_laps) valid_laps,SUM(f.pace_laps) pace_laps,SUM(f.driven_seconds) driven_seconds,
          SUM(f.valid_seconds) valid_seconds,SUM(f.pace_seconds) pace_seconds,
          SUM(f.favourite_laps) favourite_laps,SUM(f.favourite_seconds) favourite_seconds,
          SUM(f.distance_laps) distance_laps,SUM(f.distance_meters) distance_meters,
          SUM(f.podium_first) podium_first,SUM(f.podium_second) podium_second,SUM(f.podium_third) podium_third,
          MAX(f.podium_evidence) podium_evidence
        FROM (SELECT * FROM day_rollup UNION ALL SELECT * FROM current_source UNION ALL SELECT * FROM current_results
          UNION ALL SELECT * FROM result_evidence) f
        GROUP BY f.game_id,f.car_key,f.track_key`,
      args: [
        ...dirtyBindings,
        firstFullDay, firstDailyEnd, lastDailyStart, endFullDay,
        firstMonth, endMonth,
        firstFullDay, endFullDay,
        bounds.from, bounds.to, firstFullDayMs, endFullDayMs, ...dirtyBindings,
        ...dirtyBindings, bounds.from, bounds.to, firstFullDayMs, endFullDayMs,
        bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : []),
      ],
    });
    type EntityFacts = { gameId: GameId; key: string; identity: string; nativeId: string | null;
      seconds: number; laps: number; sessions: number; distanceMeters: number; distanceLaps: number; podiums: number; podiumEvidence: boolean;
      route?: DashboardFavourite["route"] };
    const decodeIdentity = (value: string, gameId: GameId, kind: "car" | "track") => {
      if (value.startsWith("[")) {
        try {
          const parsed = JSON.parse(value) as [string, string];
          const nativeId = parsed[1] || null;
          const key = kind === "car" ? dashboardCarIdentity(gameId, nativeId) : dashboardTrackIdentity(gameId, nativeId);
          return { key: key ?? "", identity: nativeId ?? "", nativeId };
        } catch { return { key: "", identity: "", nativeId: null }; }
      }
      const nativeId = value === "" || value === "-1" ? null : value;
      const key = kind === "car" ? dashboardCarIdentity(gameId, nativeId) : dashboardTrackIdentity(gameId, nativeId);
      return { key: key ?? "", identity: nativeId ?? "", nativeId };
    };
    const tracks = new Map<string, EntityFacts>(), cars = new Map<string, EntityFacts>();
    const favouriteTracks = new Map<string, EntityFacts>(), favouriteCars = new Map<string, EntityFacts>();
    for (const raw of entityResult.rows) {
      const row = raw as Row, gameId = String(row.game_id) as GameId;
      if (!KNOWN_GAME_IDS.includes(gameId)) continue;
      const track = decodeIdentity(String(row.track_key ?? ""), gameId, "track");
      const car = decodeIdentity(String(row.car_key ?? ""), gameId, "car");
      const values = {
        seconds: n(row.driven_seconds), laps: n(row.positive_laps), distanceMeters: n(row.distance_meters),
        distanceLaps: n(row.distance_laps), podiums: n(row.podium_first) + n(row.podium_second) + n(row.podium_third), podiumEvidence: n(row.podium_evidence) > 0,
      };
      const favouriteValues = { ...values, seconds: n(row.favourite_seconds), laps: n(row.favourite_laps) };
      const add = (map: Map<string, EntityFacts>, ident: typeof track, facts: typeof values) => {
        if (!ident.key) return;
        const current = map.get(ident.key) ?? { gameId, key: ident.key, identity: ident.identity, nativeId: ident.nativeId,
          seconds: 0, laps: 0, sessions: 0, distanceMeters: 0, distanceLaps: 0, podiums: 0, podiumEvidence: false };
        current.seconds += facts.seconds;
        current.laps += facts.laps;
        current.distanceMeters += facts.distanceMeters;
        current.distanceLaps += facts.distanceLaps;
        current.podiums += facts.podiums; current.podiumEvidence ||= facts.podiumEvidence;
        map.set(ident.key, current);
      };
      if (!request.gameId || request.gameId === gameId) {
        add(tracks, track, values); add(cars, car, values);
        add(favouriteTracks, track, favouriteValues); add(favouriteCars, car, favouriteValues);
      }
      const card = response.cards[gameId]!;
      card.laps += n(row.lap_count);
      card.drivenSeconds += n(row.driven_seconds);
    }
    const periodFacts = tx.execute({
      sql: `WITH dirty(session_id) AS (
          SELECT st.session_id FROM dashboard_summary_state st
          LEFT JOIN dashboard_session_summaries p ON p.session_id=st.session_id
          WHERE st.metadata_dirty!=0 OR st.deleted!=0
            OR COALESCE(st.processor_version,-1)!=${DASHBOARD_PROCESSOR_VERSION}
            OR COALESCE(p.processor_version,-1)!=${DASHBOARD_PROCESSOR_VERSION}
            OR st.published_revision!=st.source_revision OR p.session_id IS NULL
            OR p.source_revision!=st.source_revision),
        sessions_in_period AS (
          SELECT DISTINCT d.session_id FROM dashboard_session_days d
          WHERE d.utc_day>=? AND d.utc_day<?${request.gameId ? " AND d.game_id=?" : ""}
            AND NOT EXISTS(SELECT 1 FROM dirty x WHERE x.session_id=d.session_id)
          UNION
          SELECT DISTINCT l.session_id FROM dashboard_lap_index l JOIN dashboard_session_index si ON si.session_id=l.session_id
          WHERE ${needsDaySource ? "" : "0 AND "}si.ownership='mine' AND l.created_at_ms>=? AND l.created_at_ms<?
            AND (l.created_at_ms<? OR l.created_at_ms>=? OR l.session_id IN (${dirtyIn}))${request.gameId ? " AND si.game_id=?" : ""}
        ), best_values(best) AS (
          SELECT p.best_lap_seconds FROM dashboard_session_summaries p
          JOIN dashboard_session_index si ON si.session_id=p.session_id
          JOIN dashboard_summary_state st ON st.session_id=p.session_id
          WHERE si.ownership='mine' AND p.best_lap_seconds>0 AND p.pace_laps>0
            AND p.first_lap_at_ms>=? AND p.last_lap_at_ms<?
            AND st.metadata_dirty=0 AND st.deleted=0
            AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
            AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision${request.gameId ? " AND si.game_id=?" : ""}
          UNION ALL
          SELECT MIN(l.lap_time) FROM dashboard_lap_index l
          JOIN dashboard_session_index si ON si.session_id=l.session_id
          LEFT JOIN dashboard_session_summaries p ON p.session_id=si.session_id
          WHERE si.ownership='mine' AND l.created_at_ms>=? AND l.created_at_ms<?
            AND l.is_valid=1 AND l.lap_time>0 AND l.lap_time<=${Number.MAX_VALUE} AND (l.classification IS NULL OR l.classification='pace')
            AND (l.session_id IN (${dirtyIn}) OR p.session_id IS NULL
              OR COALESCE(p.processor_version,-1)!=${DASHBOARD_PROCESSOR_VERSION}
              OR p.first_lap_at_ms<? OR p.last_lap_at_ms>=?)${request.gameId ? " AND si.game_id=?" : ""}
          GROUP BY l.session_id
        )
        SELECT (SELECT COUNT(*) FROM sessions_in_period) sessions,(SELECT MIN(best) FROM best_values) best_lap_seconds`,
      args: [
        firstFullDay, endFullDay, ...(request.gameId ? [request.gameId] : []),
        bounds.from, bounds.to, firstFullDayMs, endFullDayMs, ...dirtyBindings, ...(request.gameId ? [request.gameId] : []),
        bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : []),
        bounds.from, bounds.to, ...dirtyBindings, bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : []),
      ],
    });
    const periodRow = periodFacts.rows[0] as Row | undefined;
    response.totals.sessions = n(periodRow?.sessions);
    response.totals.bestLapSeconds = nullableNumber(periodRow?.best_lap_seconds);
    const selectedRows = entityResult.rows.filter((raw) => !request.gameId || String((raw as Row).game_id) === request.gameId);
    selectPersonalHistory(database, bounds);
    const history = readDashboardHistory(tx.execute, request, bounds);
    const distance = measureDashboardDistance(tx.execute, selectedRows.map((raw) => {
      const row = raw as Row, gameId = String(row.game_id) as GameId;
      return { gameId, laps: n(row.lap_count), trackId: decodeIdentity(String(row.track_key ?? ""), gameId, "track").nativeId,
        carId: decodeIdentity(String(row.car_key ?? ""), gameId, "car").nativeId };
    }), bounds, history.trackLengthMeters);
    const carTotals = new Map<string, Omit<DashboardCarTotal, "share">>();
    const selectedTracks = new Map<string, number>(), selectedCars = new Map<string, number>();
    for (const raw of selectedRows) {
      const row = raw as Row, gameId = String(row.game_id) as GameId, lapCount = n(row.lap_count);
      const track = decodeIdentity(String(row.track_key ?? ""), gameId, "track");
      const car = decodeIdentity(String(row.car_key ?? ""), gameId, "car");
      if (track.key) selectedTracks.set(track.key, (selectedTracks.get(track.key) ?? 0) + lapCount);
      if (!car.key) continue;
      selectedCars.set(car.key, (selectedCars.get(car.key) ?? 0) + lapCount);
      const carTotal = carTotals.get(car.key) ?? { identity: car.identity, name: null, seconds: 0, laps: 0, distanceMeters: distance.byCar.get(car.key) ?? null };
      carTotal.seconds += n(row.driven_seconds); carTotal.laps += lapCount;
      carTotals.set(car.key, carTotal);
    }
    response.totals = {
      laps: selectedRows.reduce((sum, raw) => sum + n((raw as Row).lap_count), 0),
      positiveLaps: selectedRows.reduce((sum, raw) => sum + n((raw as Row).positive_laps), 0),
      validLaps: selectedRows.reduce((sum, raw) => sum + n((raw as Row).valid_laps), 0),
      drivenSeconds: selectedRows.reduce((sum, raw) => sum + n((raw as Row).driven_seconds), 0),
      validSeconds: selectedRows.reduce((sum, raw) => sum + n((raw as Row).valid_seconds), 0),
      bestLapSeconds: nullableNumber(periodRow?.best_lap_seconds), averageLapSeconds: null,
      tracks: [...selectedTracks.values()].filter((laps) => laps > 0).length,
      cars: [...selectedCars.values()].filter((laps) => laps > 0).length, sessions: n(periodRow?.sessions),
      distanceMeters: distance.total, newPersonalBests: countNewPersonalBests(history),
    };
    response.activity = history.activity;
    if (request.gameId) response.game = {
      personalBests: readDashboardTrackBests(tx.execute, history, request.gameId),
      cars: selectDashboardCarTotals(carTotals.values(), response.totals.drivenSeconds),
    };
    const totalPaceLaps = selectedRows.reduce((sum, raw) => sum + n((raw as Row).pace_laps), 0);
    const totalPaceSeconds = selectedRows.reduce((sum, raw) => sum + n((raw as Row).pace_seconds), 0);
    response.totals.averageLapSeconds = totalPaceLaps ? totalPaceSeconds / totalPaceLaps : null;
    const routeRowsByMap = new Map<string, Row[]>();
    const freeRoamRouteRows = (mapKey: string) => {
      let rows = routeRowsByMap.get(mapKey);
      if (!rows) {
        rows = tx.execute({
          sql: `SELECT r.route_id,COUNT(*) laps,SUM(l.lap_time) seconds,COUNT(DISTINCT l.session_id) sessions
            FROM time_attack_runs r JOIN laps l ON l.id=r.lap_id JOIN dashboard_session_index si ON si.session_id=l.session_id
            WHERE r.map=? AND si.ownership='mine' AND si.game_id='ac-evo' AND si.created_at_ms>=? AND si.created_at_ms<?
              AND l.lap_time>0 AND COALESCE(l.invalid_reason,'')!='incomplete'
            GROUP BY r.route_id`,
          args: [mapKey, bounds.from, bounds.to],
        }).rows as unknown as Row[];
        routeRowsByMap.set(mapKey, rows);
      }
      return rows;
    };
    // A free-roam world is one track to the game but many routes to the driver: count each run's lap under its route.
    const splitFreeRoamRoutes = (target: Map<string, EntityFacts>) => {
      for (const freeRoam of AC_EVO_FREE_ROAM_MAPS) {
        const worldKey = dashboardTrackIdentity("ac-evo", freeRoam.id);
        const world = worldKey ? target.get(worldKey) : undefined;
        if (!world) continue;
        for (const row of freeRoamRouteRows(freeRoam.key)) {
          const found = findAcEvoFreeRoamRoute(freeRoam.key, String(row.route_id));
          if (!found) continue;
          const laps = Math.min(n(row.laps), world.laps), seconds = Math.min(n(row.seconds), world.seconds);
          if (laps <= 0) continue;
          target.set(`${worldKey}#${found.route.id}`, {
            gameId: "ac-evo", key: `${worldKey}#${found.route.id}`, identity: world.identity, nativeId: world.nativeId,
            seconds, laps, sessions: n(row.sessions), distanceMeters: timeAttackRouteFacts(found.route).lengthM * laps, distanceLaps: laps,
            podiums: 0, podiumEvidence: false,
            route: { kind: found.kind, map: freeRoam.key, routeId: found.route.id, routeName: found.route.name },
          });
          world.laps -= laps; world.seconds -= seconds;
        }
        if (world.laps <= 0 && world.seconds <= 0) target.delete(worldKey!);
      }
    };
    splitFreeRoamRoutes(tracks);
    const rankedTracks = [...tracks.values()].sort((a, b) => b.seconds - a.seconds || a.gameId.localeCompare(b.gameId) || a.identity.localeCompare(b.identity) || a.key.localeCompare(b.key));
    const totalTrackSeconds = rankedTracks.reduce((sum, entity) => sum + entity.seconds, 0);
    const otherTrackSeconds = rankedTracks.slice(5).reduce((sum, entity) => sum + entity.seconds, 0);
    response.trackDistribution = {
      totalSeconds: totalTrackSeconds,
      topFive: rankedTracks.slice(0, 5).map((entity): DashboardEntityTotal => ({
        gameId: entity.gameId, identity: entity.identity,
        seconds: entity.seconds, share: totalTrackSeconds ? entity.seconds / totalTrackSeconds : 0,
        ...(entity.route ? { route: entity.route } : {}),
      })),
      othersSeconds: otherTrackSeconds, othersShare: totalTrackSeconds ? otherTrackSeconds / totalTrackSeconds : 0,
      othersCount: Math.max(0, rankedTracks.length - 5),
    };
    const members = tx.execute({
      sql: `WITH dirty(session_id) AS (${dirtyCte}), member_rows(kind,game_id,identity_key,session_id) AS (
        SELECT 'track',d.game_id,d.track_key,d.session_id FROM dashboard_session_days d
        WHERE d.utc_day>=? AND d.utc_day<? AND d.track_key!='' AND NOT EXISTS(SELECT 1 FROM dirty x WHERE x.session_id=d.session_id)
        UNION
        SELECT 'car',d.game_id,d.car_key,d.session_id FROM dashboard_session_days d
        WHERE d.utc_day>=? AND d.utc_day<? AND d.car_key!='' AND NOT EXISTS(SELECT 1 FROM dirty x WHERE x.session_id=d.session_id)
        UNION
        SELECT 'track',si.game_id,
          CASE WHEN p.session_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dirty x WHERE x.session_id=si.session_id)
            THEN p.track_key ELSE CASE WHEN si.track_id IS NULL OR si.track_id IN ('','-1') THEN '' ELSE json_array(si.game_id,si.track_id) END END,l.session_id
        FROM dashboard_lap_index l JOIN dashboard_session_index si ON si.session_id=l.session_id
        LEFT JOIN dashboard_session_summaries p ON p.session_id=si.session_id
        WHERE ${needsDaySource ? "" : "0 AND "}si.ownership='mine' AND l.created_at_ms>=? AND l.created_at_ms<?
          AND (l.session_id IN (${dirtyIn}) OR l.created_at_ms<? OR l.created_at_ms>=?)
        UNION
        SELECT 'car',si.game_id,
          CASE WHEN p.session_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dirty x WHERE x.session_id=si.session_id)
            THEN p.car_key ELSE CASE WHEN si.car_id IS NULL OR si.car_id IN ('','-1') THEN '' ELSE json_array(si.game_id,si.car_id) END END,l.session_id
        FROM dashboard_lap_index l JOIN dashboard_session_index si ON si.session_id=l.session_id
        LEFT JOIN dashboard_session_summaries p ON p.session_id=si.session_id
        WHERE ${needsDaySource ? "" : "0 AND "}si.ownership='mine' AND l.created_at_ms>=? AND l.created_at_ms<?
          AND (l.session_id IN (${dirtyIn}) OR l.created_at_ms<? OR l.created_at_ms>=?)
        UNION
        SELECT 'track',p.game_id,p.track_key,p.session_id FROM dashboard_session_summaries p
        JOIN dashboard_session_index si ON si.session_id=p.session_id JOIN dashboard_summary_state st ON st.session_id=p.session_id
          AND si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<? AND p.track_key!=''
          AND st.metadata_dirty=0 AND st.deleted=0
          AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
          AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision
        UNION
        SELECT 'car',p.game_id,p.car_key,p.session_id FROM dashboard_session_summaries p
        JOIN dashboard_session_index si ON si.session_id=p.session_id JOIN dashboard_summary_state st ON st.session_id=p.session_id
        WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<? AND p.car_key!=''
          AND st.metadata_dirty=0 AND st.deleted=0
          AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
          AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision
        UNION
        SELECT 'track',si.game_id,CASE WHEN si.track_id IS NULL OR si.track_id IN ('','-1') THEN '' ELSE json_array(si.game_id,si.track_id) END,si.session_id
        FROM dashboard_session_index si WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?
          AND si.session_id IN (${dirtyIn})
        UNION
        SELECT 'car',si.game_id,CASE WHEN si.car_id IS NULL OR si.car_id IN ('','-1') THEN '' ELSE json_array(si.game_id,si.car_id) END,si.session_id
        FROM dashboard_session_index si WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?
          AND si.session_id IN (${dirtyIn})
      )
      SELECT kind,game_id,identity_key,COUNT(DISTINCT session_id) sessions FROM member_rows GROUP BY kind,game_id,identity_key`,
      args: [
        ...dirtyBindings,
        firstFullDay, endFullDay, firstFullDay, endFullDay,
        bounds.from, bounds.to, ...dirtyBindings, firstFullDayMs, endFullDayMs,
        bounds.from, bounds.to, ...dirtyBindings, firstFullDayMs, endFullDayMs,
        bounds.from, bounds.to, // clean published track sessions
        bounds.from, bounds.to, // clean published car sessions
        bounds.from, bounds.to, ...dirtyBindings, // dirty track sessions
        bounds.from, bounds.to, ...dirtyBindings, // dirty car sessions
      ],
    });
    // Clean boundary/interior rows share published keys; raw dirty groups have disjoint session IDs.
    for (const raw of members.rows) {
      const row = raw as Row, gameId = String(row.game_id) as GameId;
      const kind = String(row.kind);
      const identity = decodeIdentity(String(row.identity_key ?? ""), gameId, kind === "car" ? "car" : "track").key;
      if (kind === "track") {
        const track = favouriteTracks.get(identity);
        if (track) track.sessions += n(row.sessions);
      } else {
        const car = favouriteCars.get(identity);
        if (car) car.sessions += n(row.sessions);
      }
    }
    splitFreeRoamRoutes(favouriteTracks);
    const chooseFavourite = (map: Map<string, EntityFacts>): DashboardFavourite | null => {
      const winner = [...map.values()].sort(compareDashboardRanking)[0];
      return winner ? { gameId: winner.gameId, identity: winner.identity, nativeId: winner.nativeId ?? "",
        seconds: winner.seconds, laps: winner.laps, sessions: winner.sessions,
        distanceMeters: winner.distanceLaps ? winner.distanceMeters : null, distanceLaps: winner.distanceLaps,
        podiums: pending || !winner.podiumEvidence ? null : winner.podiums,
        ...(winner.route ? { route: winner.route } : {}) } : null;
    };
    response.favouriteTrack = chooseFavourite(favouriteTracks);
    response.favouriteCar = chooseFavourite(favouriteCars);
    const firstFullBucket = Math.ceil(bounds.from / BUCKET_MS) * BUCKET_MS;
    const endFullBucket = Math.floor(bounds.to / BUCKET_MS) * BUCKET_MS;
    const needsBucketSource = dirtyBindings.length > 0 || bounds.from !== firstFullBucket || bounds.to !== endFullBucket;
    const timeBuckets = tx.execute({
      sql: `WITH dirty(session_id) AS (${dirtyCte}), facts AS (
        SELECT b.bucket_start_ms,b.game_id,b.valid_laps,b.positive_laps,b.driven_seconds,b.podium_first,b.podium_second,b.podium_third
        FROM dashboard_time_buckets b WHERE b.bucket_start_ms>=? AND b.bucket_start_ms+?<=?
        UNION ALL
        SELECT old.bucket_start_ms,old.game_id,-old.valid_laps,-old.positive_laps,-old.driven_seconds,-old.podium_first,-old.podium_second,-old.podium_third
        FROM dashboard_session_time_buckets old JOIN dirty d ON d.session_id=old.session_id
        WHERE old.bucket_start_ms>=? AND old.bucket_start_ms+?<=?
        UNION ALL
        SELECT CAST(l.created_at_ms/? AS INTEGER)*?,si.game_id,SUM(l.is_valid=1 AND l.lap_time>0),SUM(l.lap_time>0),
          SUM(CASE WHEN l.lap_time>0 THEN l.lap_time ELSE 0 END),0,0,0
        FROM dashboard_lap_index l JOIN dashboard_session_index si ON si.session_id=l.session_id
        WHERE ${needsBucketSource ? "" : "0 AND "}si.ownership='mine' AND l.created_at_ms>=? AND l.created_at_ms<?
          AND (l.session_id IN (${dirtyIn}) OR l.created_at_ms<? OR l.created_at_ms>=?)
        GROUP BY CAST(l.created_at_ms/? AS INTEGER)*?,si.game_id
      ), current_results AS (
        SELECT CAST(si.created_at_ms/? AS INTEGER)*?,si.game_id,0,0,0,
          SUM(r.finishing_position=1),SUM(r.finishing_position=2),SUM(r.finishing_position=3)
        FROM session_results r JOIN dashboard_session_index si ON si.session_id=r.session_id
        WHERE ${needsBucketSource ? "" : "0 AND "}si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?
          AND (si.session_id IN (${dirtyIn}) OR si.created_at_ms<? OR si.created_at_ms>=?)
          AND lower(trim(si.session_type)) LIKE 'race%' AND r.outcome_status='confirmed' AND r.classification='finished'
          AND r.finishing_position>0 AND r.finishing_position=CAST(r.finishing_position AS INTEGER)
        GROUP BY CAST(si.created_at_ms/? AS INTEGER)*?,si.game_id
      )
      SELECT bucket_start_ms,game_id,SUM(valid_laps) valid_laps,SUM(positive_laps) positive_laps,
        SUM(driven_seconds) driven_seconds,SUM(podium_first) podium_first,SUM(podium_second) podium_second,
        SUM(podium_third) podium_third FROM (SELECT * FROM facts UNION ALL SELECT * FROM current_results)
        GROUP BY bucket_start_ms,game_id ORDER BY bucket_start_ms,game_id`,
      args: [
        ...dirtyBindings,
        firstFullBucket, BUCKET_MS, endFullBucket,
        firstFullBucket, BUCKET_MS, endFullBucket,
        BUCKET_MS, BUCKET_MS, bounds.from, bounds.to, ...dirtyBindings, firstFullBucket, endFullBucket,
        BUCKET_MS, BUCKET_MS,
        BUCKET_MS, BUCKET_MS, bounds.from, bounds.to, ...dirtyBindings, firstFullBucket, endFullBucket,
        BUCKET_MS, BUCKET_MS,
      ],
    });
    const heat = new Map<string, { validLaps: number; positiveLaps: number; drivenSeconds: number; podiums: number }>();
    for (const raw of timeBuckets.rows) {
      const row = raw as Row;
      if (request.gameId && String(row.game_id) !== request.gameId) continue;
      const day = new Date(n(row.bucket_start_ms)).toISOString().slice(0, 10);
      const aggregate = heat.get(day) ?? { validLaps: 0, positiveLaps: 0, drivenSeconds: 0, podiums: 0 };
      aggregate.validLaps += n(row.valid_laps); aggregate.positiveLaps += n(row.positive_laps);
      aggregate.drivenSeconds += n(row.driven_seconds);
      aggregate.podiums += n(row.podium_first) + n(row.podium_second) + n(row.podium_third);
      heat.set(day, aggregate);
    }
    response.calendar = response.calendar.map((bucket) => {
      const values = heat.get(bucket.day);
      return values ? { ...bucket, ...values, cleanRate: values.positiveLaps ? values.validLaps / values.positiveLaps : null } : bucket;
    });
    const consistencyResult = tx.execute({
      sql: `WITH RECURSIVE moments(session_id,n,mean,m2) AS (
        SELECT p.session_id,p.pace_laps,p.valid_mean_seconds,p.valid_m2_seconds
        FROM dashboard_session_summaries p JOIN dashboard_session_index si ON si.session_id=p.session_id
        JOIN dashboard_summary_state st ON st.session_id=p.session_id
        WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?
          AND p.first_lap_at_ms>=? AND p.last_lap_at_ms<?
          AND p.pace_laps>=2 AND p.valid_mean_seconds IS NOT NULL AND p.valid_m2_seconds IS NOT NULL
          AND p.car_key IS NOT NULL AND p.car_key!='' AND p.track_key IS NOT NULL AND p.track_key!=''
          AND st.metadata_dirty=0 AND st.deleted=0
          AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
          AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision${request.gameId ? " AND si.game_id=?" : ""}
        UNION ALL
        SELECT l.session_id,COUNT(*),AVG(l.lap_time),SUM((l.lap_time-avg_time.mean)*(l.lap_time-avg_time.mean))
        FROM dashboard_lap_index l JOIN dashboard_session_index si ON si.session_id=l.session_id
        LEFT JOIN dashboard_session_summaries p ON p.session_id=l.session_id
        JOIN (SELECT l.session_id,AVG(l.lap_time) mean FROM dashboard_lap_index l
          LEFT JOIN dashboard_session_summaries p ON p.session_id=l.session_id
          WHERE l.created_at_ms>=? AND l.created_at_ms<? AND l.is_valid=1 AND l.lap_time>0
            AND (l.classification IS NULL OR l.classification='pace') AND l.lap_time<=${Number.MAX_VALUE}
            AND (l.session_id IN (${dirtyIn}) OR p.session_id IS NULL
              OR COALESCE(p.processor_version,-1)!=${DASHBOARD_PROCESSOR_VERSION}
              OR p.first_lap_at_ms<? OR p.last_lap_at_ms>=?)
          GROUP BY l.session_id) avg_time ON avg_time.session_id=l.session_id
        WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?
          AND l.created_at_ms>=? AND l.created_at_ms<? AND l.is_valid=1 AND l.lap_time>0
          AND (l.classification IS NULL OR l.classification='pace') AND l.lap_time<=${Number.MAX_VALUE}
          AND (l.session_id IN (${dirtyIn}) OR p.session_id IS NULL
            OR COALESCE(p.processor_version,-1)!=${DASHBOARD_PROCESSOR_VERSION}
            OR p.first_lap_at_ms<? OR p.last_lap_at_ms>=?)
          AND si.car_id IS NOT NULL AND si.car_id!='' AND si.car_id!='-1'
          AND si.track_id IS NOT NULL AND si.track_id!='' AND si.track_id!='-1'
          ${request.gameId ? "AND si.game_id=?" : ""}
        GROUP BY l.session_id
      ), eligible AS (
        SELECT session_id,n,mean,m2/n variance FROM moments WHERE n>=2 AND n>0 AND mean IS NOT NULL AND m2 IS NOT NULL
      ), deviations AS (
        SELECT sqrt(MAX(variance,0)) sd FROM eligible
      )
      SELECT COUNT(*) sessions,AVG(sd) average_sd,
        SUM(CASE WHEN sd<0.1 THEN 1 ELSE 0 END) b0,
        SUM(CASE WHEN sd>=0.1 AND sd<0.2 THEN 1 ELSE 0 END) b1,
        SUM(CASE WHEN sd>=0.2 AND sd<0.5 THEN 1 ELSE 0 END) b2,
        SUM(CASE WHEN sd>=0.5 AND sd<1 THEN 1 ELSE 0 END) b3,
        SUM(CASE WHEN sd>=1 AND sd<2 THEN 1 ELSE 0 END) b4,
        SUM(CASE WHEN sd>=2 AND sd<=5 THEN 1 ELSE 0 END) b5,
        SUM(CASE WHEN sd>5 THEN 1 ELSE 0 END) b6
      FROM deviations`,
      args: [
        bounds.from, bounds.to, bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : []),
        bounds.from, bounds.to, ...dirtyBindings, bounds.from, bounds.to, bounds.from, bounds.to,
        bounds.from, bounds.to, ...dirtyBindings, bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : []),
      ],
    });
    const consistency = consistencyResult.rows[0] as Row | undefined;
    response.consistency = {
      sessions: n(consistency?.sessions), averageStandardDeviation: nullableNumber(consistency?.average_sd),
      deviations: Array.from({ length: 7 }, (_, index) => n(consistency?.[`b${index}`])),
    };
    type RecentPeriod = "interval" | "all-time";
    const queryRecent = (period: RecentPeriod, offset: number) => tx.execute({
      sql: `SELECT si.session_id,si.game_id,si.created_at_ms,si.session_type,si.car_id,si.track_id,
        CASE WHEN st.metadata_dirty=0 AND st.deleted=0
          AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
          AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision THEN p.lap_count
          ELSE (SELECT COUNT(*) FROM dashboard_history_lap_index l WHERE l.session_id=si.session_id) END lap_count,
        CASE WHEN st.metadata_dirty=0 AND st.deleted=0
          AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
          AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision THEN p.best_lap_seconds
          ELSE (SELECT MIN(l.lap_time) FROM dashboard_history_lap_index l WHERE l.session_id=si.session_id
            AND l.is_valid=1 AND l.lap_time>0 AND l.lap_time<=${Number.MAX_VALUE} AND (l.classification IS NULL OR l.classification='pace')) END best_lap_seconds,
        CASE WHEN lower(trim(si.session_type)) LIKE 'race%' THEN (SELECT r.finishing_position FROM session_results r
          WHERE r.session_id=si.session_id AND r.outcome_status='confirmed' AND r.classification='finished'
            AND r.finishing_position>0 AND r.finishing_position=CAST(r.finishing_position AS INTEGER) LIMIT 1) END finishing_position,
        (SELECT s.driver_attribution_stints FROM main.sessions s WHERE s.id=si.session_id) session_stints,
        (SELECT json_group_array(json_array(lap_time,is_valid,driver_attribution_stints,source_clock_domain,source_lap_start_ms,source_lap_end_ms))
          FROM (SELECT l.* FROM main.laps l
          WHERE l.session_id=si.session_id AND l.lap_time>0 AND l.lap_time<=${Number.MAX_VALUE} ORDER BY l.lap_number,l.id)) timed_laps
        FROM dashboard_history_session_index si
        LEFT JOIN dashboard_summary_state st ON st.session_id=si.session_id
        LEFT JOIN dashboard_session_summaries p ON p.session_id=si.session_id
        WHERE si.ownership='mine'${period === "interval" ? " AND si.created_at_ms>=? AND si.created_at_ms<?" : ""}${request.gameId ? " AND si.game_id=?" : ""}
        ORDER BY si.created_at_ms DESC,si.session_id DESC LIMIT 10 OFFSET ?`,
      args: [...(period === "interval" ? [bounds.from, bounds.to] : []), ...(request.gameId ? [request.gameId] : []), offset],
    });
    const toRecentSession = (raw: unknown): DashboardRecentSession => {
      const row = raw as Row, gameId = String(row.game_id) as GameId;
      return {
        id: n(row.session_id), gameId, createdAt: new Date(n(row.created_at_ms)).toISOString(),
        sessionType: row.session_type == null ? null : String(row.session_type),
        car: { id: row.car_id == null ? null : String(row.car_id), name: null },
        track: { id: row.track_id == null ? null : String(row.track_id), name: null },
        lapCount: n(row.lap_count), laps: parseTimedLaps(row.timed_laps, row.session_stints), bestLapSeconds: nullableNumber(row.best_lap_seconds),
        isPersonalBest: history.personalBestSessions.has(n(row.session_id)),
        finishingPosition: nullableNumber(row.finishing_position),
      };
    };
    // An AC EVO free-roam visit is no session to the driver: list each of its recorded runs instead, newest first.
    // A visit without a matched run lists nothing, so later pages fill the rows it would have taken.
    const readRecentSessions = (period: RecentPeriod, limit: number): DashboardRecentSession[] => {
      const recentRows: DashboardRecentSession[] = [];
      for (let offset = 0; recentRows.length < limit; offset += 10) {
        const page = queryRecent(period, offset).rows.map(toRecentSession);
        const freeRoam = new Map(page
          .filter((session) => session.gameId === "ac-evo" && AC_EVO_FREE_ROAM_MAPS.some((map) => map.id === session.track.id))
          .map((session) => [session.id, session]));
        recentRows.push(...page.filter((session) => !freeRoam.has(session.id)));
        recentRows.push(...readFreeRoamRuns(tx.execute, freeRoam, history.personalBestRunLaps));
        if (page.length < 10) break;
      }
      return recentRows
        .sort((a, b) => instant(b.createdAt) - instant(a.createdAt) || b.id - a.id || (b.run?.lapId ?? 0) - (a.run?.lapId ?? 0))
        .slice(0, limit);
    };
    response.recentSessions = readRecentSessions("interval", 10);
    response.latestSession = readRecentSessions("all-time", 1)[0] ?? null;
    response.latestRecapSessionId = response.latestSession?.id ?? null;
    const sessionStats = tx.execute({
      sql: `SELECT
          SUM(CASE WHEN st.capture_dirty=0 THEN si.personal_duration ELSE 0 END) duration_seconds,
          SUM(CASE WHEN st.capture_dirty=0 AND si.personal_duration IS NOT NULL THEN 1 ELSE 0 END) with_duration,
          SUM(CASE WHEN si.personal_duration_coverage='partial' THEN 1 ELSE 0 END) partial_duration,
          COUNT(*) sessions_in_scope,
          EXISTS (SELECT 1 FROM session_results r JOIN dashboard_session_index result_si ON result_si.session_id=r.session_id
            WHERE result_si.ownership='mine' AND result_si.created_at_ms>=? AND result_si.created_at_ms<?
              AND lower(trim(result_si.session_type)) LIKE 'race%' AND r.outcome_status='confirmed' AND r.classification='finished'
              AND r.finishing_position>0 AND r.finishing_position=CAST(r.finishing_position AS INTEGER)${request.gameId ? " AND result_si.game_id=?" : ""}) podium_evidence,
          SUM(CASE WHEN podium_status='confirmed' AND podium_position=1 THEN 1 ELSE 0 END) firsts,
          SUM(CASE WHEN podium_status='confirmed' AND podium_position=2 THEN 1 ELSE 0 END) seconds,
          SUM(CASE WHEN podium_status='confirmed' AND podium_position=3 THEN 1 ELSE 0 END) thirds
        FROM dashboard_session_summaries p JOIN dashboard_session_index si ON si.session_id=p.session_id
        JOIN dashboard_summary_state st ON st.session_id=p.session_id
        WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?
          AND st.metadata_dirty=0 AND st.deleted=0
          AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
          AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision${request.gameId ? " AND si.game_id=?" : ""}`,
      args: [bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : []), bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : [])],
    });
    const stats = sessionStats.rows[0] as Row | undefined;
    const durationSeconds = n(stats?.duration_seconds);
    const withDuration = n(stats?.with_duration);
    const classified: Record<DashboardSessionType, number> = { practice: 0, qualifying: 0, race: 0, unknown: 0 };
    const durationRows = tx.execute({
      sql: `SELECT si.personal_session_type kind,
        SUM(si.personal_duration) seconds
        FROM dashboard_session_summaries p JOIN dashboard_session_index si ON si.session_id=p.session_id
        JOIN dashboard_summary_state st ON st.session_id=p.session_id
        WHERE si.ownership='mine' AND si.created_at_ms>=? AND si.created_at_ms<?
          AND st.capture_dirty=0 AND si.personal_duration IS NOT NULL
          AND st.metadata_dirty=0 AND st.deleted=0
          AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
          AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision${request.gameId ? " AND si.game_id=?" : ""}
        GROUP BY kind`,
      args: [bounds.from, bounds.to, ...(request.gameId ? [request.gameId] : [])],
    });
    for (const raw of durationRows.rows) {
      const row = raw as Row, kind = String(row.kind) as DashboardSessionType;
      classified[kind] += n(row.seconds);
    }
    response.sessionTypes = {
      shares: (Object.entries(classified) as [DashboardSessionType, number][]).map(([kind, seconds]) => ({ kind, seconds, share: durationSeconds ? seconds / durationSeconds : 0 })),
      totalSeconds: durationSeconds, unknownSeconds: classified.unknown, unknownShare: durationSeconds ? classified.unknown / durationSeconds : 0,
      sessionsWithDuration: withDuration, sessionsWithoutDuration: Math.max(0, n(stats?.sessions_in_scope) - withDuration),
      durationCoverage: withDuration === 0 ? "unavailable"
        : mineSessions > withDuration || n(stats?.partial_duration) > 0 ? "partial" : "complete",
    };
    const first = n(stats?.firsts), second = n(stats?.seconds), third = n(stats?.thirds);
    response.podiums = { total: first + second + third, first, second, third, available: n(stats?.podium_evidence) > 0 };
    response.sessionTypes.sessionsWithoutDuration = Math.max(0, mineSessions - withDuration);
    return response;
  }).deferred();
}

/** Full-history totals for one game, summed from the published monthly rollups. */
export async function getDriverCareerTotals(gameId: GameId): Promise<DriverProfileCareer> {
  const [entities, sessionCounts] = await Promise.all([
    readClient.execute({
      sql: `SELECT track_key,SUM(lap_count) laps,SUM(driven_seconds) driven_seconds,
          SUM(distance_laps) distance_laps,SUM(distance_meters) distance_meters
        FROM dashboard_month_entities WHERE game_id=? GROUP BY track_key`,
      args: [gameId],
    }),
    readClient.execute({
      sql: `SELECT (SELECT COUNT(DISTINCT session_id) FROM dashboard_session_days WHERE game_id=?) sessions,
          (SELECT COUNT(*) FROM dashboard_session_index si
            LEFT JOIN dashboard_summary_state st ON st.session_id=si.session_id
            LEFT JOIN dashboard_session_summaries p ON p.session_id=si.session_id
            WHERE si.ownership='mine' AND si.game_id=? AND NOT COALESCE(st.metadata_dirty=0 AND st.capture_dirty=0 AND st.deleted=0
              AND st.processor_version=${DASHBOARD_PROCESSOR_VERSION} AND p.processor_version=${DASHBOARD_PROCESSOR_VERSION}
              AND st.published_revision=st.source_revision AND p.source_revision=st.source_revision, 0))
          + (SELECT COUNT(DISTINCT d.session_id) FROM dashboard_session_days d
            LEFT JOIN dashboard_session_index si ON si.session_id=d.session_id AND si.ownership='mine'
            WHERE d.game_id=? AND si.session_id IS NULL) pending_sessions`,
      args: [gameId, gameId, gameId],
    }),
  ]);
  const career = { laps: 0, drivenSeconds: 0, distanceMeters: 0, distanceLaps: 0 };
  const circuits = new Set<string>();
  for (const row of entities.rows as unknown as Row[]) {
    const laps = n(row.laps);
    career.laps += laps;
    career.drivenSeconds += n(row.driven_seconds);
    career.distanceLaps += n(row.distance_laps);
    career.distanceMeters += n(row.distance_meters);
    const trackKey = String(row.track_key ?? "");
    const nativeId = trackKey.startsWith("[") ? (JSON.parse(trackKey) as [string, string])[1] : trackKey;
    const identity = nativeId === "-1" ? null : dashboardTrackIdentity(gameId, nativeId);
    if (laps > 0 && identity) circuits.add(identity);
  }
  const counts = sessionCounts.rows[0] as unknown as Row;
  return {
    ...career,
    distanceMeters: career.distanceLaps > 0 ? career.distanceMeters : null,
    circuits: circuits.size,
    sessions: n(counts.sessions),
    pendingSessions: n(counts.pending_sessions),
  };
}
