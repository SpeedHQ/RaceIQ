import { client, readClient } from "@raceiq/db";
import { withDatabaseTransaction } from "@raceiq/db/write-coordination";
import { dashboardCarIdentity, dashboardTrackIdentity, dashboardLapMetricFlags } from "@raceiq/shared/racing/sessions/dashboard";
import type { TrackConditions } from "../ai/track-conditions";
import { getTrackLengthMeters } from "../tracks/info";
import type { GameId } from "@raceiq/shared/games/ids";
import { dashboardLapAttribution, dashboardHasSelfStint, dashboardDurationAttribution, type DashboardDurationAttribution } from "@raceiq/shared/dashboard-input";

export const DASHBOARD_PROCESSOR_VERSION = 6;
const LAP_PAGE_SIZE = 256;
const TIME_BUCKET_MS = 15 * 60 * 1000;
const CAPTURE_BASELINE_FIELDS = [
  "track_key", "sector_layout_key", "sector_count", "sector_status",
  "elapsed_seconds", "duration_status", "weather_revision", "weather_status",
  "capture_revision", "evidence_version", "track_length_meters",
  "source_sector_starts_json", "weather_conditions_json",
  "duration_attribution_json",
] as const;
const CAPTURE_BASELINE_SQL = `json_array(${CAPTURE_BASELINE_FIELDS.map((field) => `p.${field}`).join(",")})`;

type EvidenceStatus = "available" | "unavailable" | "pending";
export interface DashboardCaptureFacts {
  sourceRevision: number;
  captureRevision: string;
  duration: { status: EvidenceStatus; elapsedSeconds: number | null; attribution?: DashboardDurationAttribution | null };
  sectorLayout: { status: EvidenceStatus; key: string; sectorCount: number; starts: readonly number[] } | null;
  weather: { status: EvidenceStatus; revision: string | null; conditions: TrackConditions | null };
  trackLengthMeters: number | null;
  sourceSectorStarts: readonly number[] | null;
}
type DbRow = Record<string, unknown>;
export interface DashboardPublicationHooks {
  signal?: AbortSignal;
  candidatePrepared?: (sessionId: number, candidate: DashboardPublicationCandidate) => Promise<void> | void;
  transactionOpen?: (sessionId: number) => Promise<void> | void;
  beforeCommit?: (sessionId: number) => Promise<void> | void;
  afterCommit?: (sessionId: number) => Promise<void> | void;
}
export interface DashboardPublicationCandidate {
  readonly sessionId: number;
  readonly sourceRevision: number;
  readonly deleted: boolean;
  readonly publishedRevision: number;
  readonly publicationBaseline: string | null;
  readonly metadataDirty: boolean;
  readonly captureDirty: boolean;
  readonly captureReady: boolean;
  readonly session: Readonly<DbRow> | null;
}
interface DashboardTransaction {
  execute(statement: { sql: string; args?: (string | number | null)[] }): Promise<{ rows: DbRow[] }>;
}
type DayContribution = {
  utc_day: string; game_id: string; car_key: string; track_key: string;
  lap_count: number; positive_laps: number; valid_laps: number; pace_laps: number;
  driven_seconds: number; valid_seconds: number; pace_seconds: number;
  best_lap_seconds: number | null; mean_lap_seconds: number | null; m2_lap_seconds: number | null;
  favourite_laps: number; favourite_seconds: number; distance_laps: number; distance_meters: number | null;
  podium_first: number; podium_second: number; podium_third: number;
};
type TimeContribution = {
  bucket_start_ms: number; game_id: string; valid_laps: number; pace_laps: number; positive_laps: number;
  driven_seconds: number; valid_seconds: number; pace_seconds: number; podium_first: number; podium_second: number; podium_third: number;
};
type LapTotals = Omit<DayContribution, "utc_day" | "game_id" | "car_key" | "track_key">;
type Moment = { count: number; mean: number; m2: number };
const number = (value: unknown): number => Number(value ?? 0);
const nullableNumber = (value: unknown): number | null => value == null ? null : Number(value);
const stringOrNull = (value: unknown): string | null => value == null ? null : String(value);
function timestamp(value: unknown): number {
  const raw = String(value ?? "");
  const naive = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(raw) && !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const result = Date.parse(naive ? `${raw.replace(" ", "T")}Z` : raw);
  if (!Number.isFinite(result)) throw new RangeError("Invalid dashboard source timestamp");
  return result;
}
function mergeMoments(left: Moment, right: Moment): Moment {
  if (!left.count) return right;
  if (!right.count) return left;
  const count = left.count + right.count;
  const delta = right.mean - left.mean;
  return { count, mean: left.mean + delta * right.count / count, m2: left.m2 + right.m2 + delta * delta * left.count * right.count / count };
}
function removeMoments(total: Moment, removed: Moment): Moment {
  if (!removed.count) return total;
  if (removed.count > total.count) throw new Error("Dashboard contribution count underflow");
  if (removed.count === total.count) return { count: 0, mean: 0, m2: 0 };
  const count = total.count - removed.count;
  const mean = (total.count * total.mean - removed.count * removed.mean) / count;
  const delta = removed.mean - total.mean;
  const m2 = total.m2 - removed.m2 - delta * delta * count * removed.count / total.count;
  if (!Number.isFinite(mean) || !Number.isFinite(m2) || m2 < -Math.max(1e-9, Math.abs(total.m2) * 1e-12)) {
    throw new RangeError("Invalid dashboard moment subtraction");
  }
  return { count, mean, m2: Math.max(0, m2) };
}
function stats(row: DbRow, countName: string, meanName: string, m2Name: string): Moment {
  return { count: number(row[countName]), mean: number(row[meanName]), m2: number(row[m2Name]) };
}
const DAY_COLUMNS = ["lap_count", "positive_laps", "valid_laps", "pace_laps", "driven_seconds", "valid_seconds", "pace_seconds", "favourite_laps", "favourite_seconds", "distance_laps", "distance_meters", "podium_first", "podium_second", "podium_third"] as const;
const ENTITY_FIELDS = [...DAY_COLUMNS, "valid_mean_seconds", "valid_m2_seconds"] as const;
/** Values in `ENTITY_FIELDS` order, or null when the entity has no contributions left. */
// fallow-ignore-next-line complexity -- moved from the day and month rollups unchanged
function nextEntityValues(current: DbRow | undefined, row: DayContribution, sign: 1 | -1): (number | null)[] | null {
  const currentValues = Object.fromEntries(DAY_COLUMNS.map((field) => [field, number(current?.[field])])) as Record<typeof DAY_COLUMNS[number], number>;
  const next = Object.fromEntries(DAY_COLUMNS.map((field) => [field, currentValues[field] + sign * number(row[field])])) as Record<typeof DAY_COLUMNS[number], number>;
  for (const field of ["lap_count", "positive_laps", "valid_laps", "pace_laps", "favourite_laps", "distance_laps", "podium_first", "podium_second", "podium_third"] as const) {
    if (next[field] < 0) throw new Error(`Dashboard ${field} contribution underflow`);
  }
  // Quality counters stay in valid_*; pace moments use pace_laps as denominator.
  const currentMoments = current ? stats(current, "pace_laps", "valid_mean_seconds", "valid_m2_seconds") : { count: 0, mean: 0, m2: 0 };
  const contributionMoments = { count: number(row.pace_laps), mean: number(row.mean_lap_seconds), m2: number(row.m2_lap_seconds) };
  const moments = sign === 1 ? mergeMoments(currentMoments, contributionMoments) : removeMoments(currentMoments, contributionMoments);
  if (next.lap_count === 0 && next.pace_laps === 0 && next.valid_laps === 0 && next.podium_first === 0 && next.podium_second === 0 && next.podium_third === 0) return null;
  return ENTITY_FIELDS.map((field) => field === "valid_mean_seconds" ? (moments.count ? moments.mean : null)
    : field === "valid_m2_seconds" ? (moments.count ? moments.m2 : null) : next[field]);
}
async function adjustDayEntity(tx: DashboardTransaction, row: DayContribution, sign: 1 | -1): Promise<void> {
  const keyArgs = [row.utc_day, row.game_id, row.car_key, row.track_key];
  const result = await tx.execute({ sql: "SELECT * FROM dashboard_day_entities WHERE utc_day=? AND game_id=? AND car_key=? AND track_key=?", args: keyArgs });
  const current = result.rows[0] as DbRow | undefined;
  const values = nextEntityValues(current, row, sign);
  if (!values) {
    await tx.execute({ sql: "DELETE FROM dashboard_day_entities WHERE utc_day=? AND game_id=? AND car_key=? AND track_key=?", args: keyArgs });
    return;
  }
  await tx.execute({
    sql: `INSERT INTO dashboard_day_entities(utc_day, game_id, car_key, track_key, ${ENTITY_FIELDS.join(", ")})
      VALUES (?, ?, ?, ?, ${ENTITY_FIELDS.map(() => "?").join(",")})
      ON CONFLICT(utc_day, game_id, car_key, track_key) DO UPDATE SET ${ENTITY_FIELDS.map((field) => `${field}=excluded.${field}`).join(", ")}`,
    args: [...keyArgs, ...values],
  });
}
async function adjustMonthEntity(tx: DashboardTransaction, row: DayContribution, sign: 1 | -1): Promise<void> {
  const utcMonth = row.utc_day.slice(0, 7);
  const keyArgs = [utcMonth, row.game_id, row.car_key, row.track_key];
  const result = await tx.execute({ sql: "SELECT * FROM dashboard_month_entities WHERE utc_month=? AND game_id=? AND car_key=? AND track_key=?", args: keyArgs });
  const current = result.rows[0] as DbRow | undefined;
  const values = nextEntityValues(current, row, sign);
  if (!values) {
    await tx.execute({ sql: "DELETE FROM dashboard_month_entities WHERE utc_month=? AND game_id=? AND car_key=? AND track_key=?", args: keyArgs });
    return;
  }
  await tx.execute({
    sql: `INSERT INTO dashboard_month_entities(utc_month,game_id,car_key,track_key,${ENTITY_FIELDS.join(",")})
      VALUES (?,?,?, ?,${ENTITY_FIELDS.map(() => "?").join(",")})
      ON CONFLICT(utc_month,game_id,car_key,track_key) DO UPDATE SET ${ENTITY_FIELDS.map((field) => `${field}=excluded.${field}`).join(",")}`,
    args: [...keyArgs, ...values],
  });
}
async function adjustTimeBucket(tx: DashboardTransaction, row: TimeContribution, sign: 1 | -1): Promise<void> {
  const keys = [row.bucket_start_ms, row.game_id];
  const existing = await tx.execute({ sql: "SELECT * FROM dashboard_time_buckets WHERE bucket_start_ms=? AND game_id=?", args: keys });
  const current = existing.rows[0] as DbRow | undefined;
  const fields = ["valid_laps", "pace_laps", "positive_laps", "driven_seconds", "valid_seconds", "pace_seconds", "podium_first", "podium_second", "podium_third"] as const;
  const next = Object.fromEntries(fields.map((field) => [field, number(current?.[field]) + sign * number(row[field])])) as Record<typeof fields[number], number>;
  for (const field of ["valid_laps", "pace_laps", "positive_laps", "podium_first", "podium_second", "podium_third"] as const) if (next[field] < 0) throw new Error(`Dashboard ${field} bucket underflow`);
  if (next.valid_laps === 0 && next.pace_laps === 0 && next.positive_laps === 0 && next.podium_first === 0 && next.podium_second === 0 && next.podium_third === 0) {
    await tx.execute({ sql: "DELETE FROM dashboard_time_buckets WHERE bucket_start_ms=? AND game_id=?", args: keys });
  } else {
    await tx.execute({
      sql: `INSERT INTO dashboard_time_buckets(bucket_start_ms, game_id, ${fields.join(", ")}) VALUES (?, ?, ${fields.map(() => "?").join(",")})
        ON CONFLICT(bucket_start_ms, game_id) DO UPDATE SET ${fields.map((field) => `${field}=excluded.${field}`).join(", ")}`,
      args: [...keys, ...fields.map((field) => next[field])],
    });
  }
}

function timeBucketAt(bucketMap: Map<number, TimeContribution>, gameId: string, stampMs: number): TimeContribution {
  const bucketStart = Math.floor(stampMs / TIME_BUCKET_MS) * TIME_BUCKET_MS;
  let bucket = bucketMap.get(bucketStart);
  if (!bucket) {
    bucket = { bucket_start_ms: bucketStart, game_id: gameId, valid_laps: 0, pace_laps: 0, positive_laps: 0, driven_seconds: 0,
      valid_seconds: 0, pace_seconds: 0, podium_first: 0, podium_second: 0, podium_third: 0 };
    bucketMap.set(bucketStart, bucket);
  }
  return bucket;
}

/** Snapshot candidate before expensive work. Evidence must carry this exact revision. */
export async function prepareDashboardPublicationCandidate(sessionId: number): Promise<DashboardPublicationCandidate | null> {
  const result = await readClient.execute({
    sql: `SELECT st.source_revision, st.published_revision, st.processor_version, st.metadata_dirty, st.deleted, st.capture_dirty, st.capture_ready, s.id, s.game_id, s.ownership, s.created_at,
        s.car_id, s.track_id, s.session_type, s.raw_file, s.source,s.owner_user_id,s.cloud_import_origin,s.cloud_import_lap_id,
        s.driver_attribution_stints,s.capture_format_version, r.outcome_status, r.classification, r.finishing_position,
        (SELECT online_user_id FROM local_account_owner WHERE id=1) local_owner_user_id,
        CASE WHEN p.session_id IS NULL THEN NULL ELSE ${CAPTURE_BASELINE_SQL} END AS publication_baseline
      FROM dashboard_summary_state st LEFT JOIN sessions s ON s.id=st.session_id
      LEFT JOIN session_results r ON r.session_id=s.id
      LEFT JOIN dashboard_session_summaries p ON p.session_id=st.session_id WHERE st.session_id=?`,
    args: [sessionId],
  });
  const row = result.rows[0] as DbRow | undefined;
  if (!row) return null;
  const session = row.id == null ? null : Object.freeze({ ...row });
  return Object.freeze({
    sessionId,
    sourceRevision: number(row.source_revision),
    publishedRevision: number(row.published_revision),
    publicationBaseline: stringOrNull(row.publication_baseline),
    metadataDirty: number(row.metadata_dirty) !== 0,
    deleted: number(row.deleted) !== 0,
    captureDirty: number(row.capture_dirty) !== 0,
    captureReady: number(row.capture_ready) !== 0,
    session,
  });
}

let dashboardPublicationNotifier: (() => void) | null = null;
export function setDashboardPublicationNotifier(notifier: (() => void) | null): void {
  dashboardPublicationNotifier = notifier;
}

const EVIDENCE_STATUSES: readonly string[] = ["available", "unavailable", "pending"];
const isTrackFraction = (start: number): boolean => Number.isFinite(start) && start >= 0 && start < 1;

function isUsableSectorLayout(layout: DashboardCaptureFacts["sectorLayout"]): boolean {
  if (layout?.status !== "available") return true;
  return layout.key.trim() !== ""
    && Number.isInteger(layout.sectorCount) && layout.sectorCount >= 1 && layout.sectorCount <= 16
    && layout.starts.length === layout.sectorCount && layout.starts.every(isTrackFraction);
}

function isUsableDuration({ status, elapsedSeconds }: DashboardCaptureFacts["duration"]): boolean {
  if (status !== "available") return EVIDENCE_STATUSES.includes(status);
  return Number.isFinite(elapsedSeconds) && elapsedSeconds! >= 0;
}

function isUsableWeather({ status, conditions }: DashboardCaptureFacts["weather"]): boolean {
  return status === "available" ? conditions !== null : EVIDENCE_STATUSES.includes(status);
}

const areUsableSectorStarts = (starts: DashboardCaptureFacts["sourceSectorStarts"]): boolean =>
  starts === null || (starts.length >= 2 && starts.every(isTrackFraction));
const isUsableTrackLength = (meters: DashboardCaptureFacts["trackLengthMeters"]): boolean =>
  meters === null || (Number.isFinite(meters) && meters > 0);

function isUsableCaptureEvidence(evidence: DashboardCaptureFacts, revision: number): boolean {
  return evidence.sourceRevision === revision && evidence.captureRevision.trim() !== ""
    && isUsableDuration(evidence.duration)
    && isUsableSectorLayout(evidence.sectorLayout)
    && areUsableSectorStarts(evidence.sourceSectorStarts)
    && isUsableWeather(evidence.weather)
    && isUsableTrackLength(evidence.trackLengthMeters);
}

interface PublishedCapture {
  sectorLayoutKey: string | null; sectorCount: number | null; sectorStatus: string;
  elapsedSeconds: number | null; durationStatus: string; durationAttribution: DashboardDurationAttribution | null;
  weatherRevision: string | null; weatherStatus: string; weatherConditions: TrackConditions | null;
  captureRevision: string | null; evidenceVersion: number;
  trackLengthMeters: number | null; sourceSectorStarts: readonly number[] | null;
}
const PENDING_CAPTURE: Readonly<PublishedCapture> = {
  sectorLayoutKey: null, sectorCount: null, sectorStatus: "pending",
  elapsedSeconds: null, durationStatus: "pending", durationAttribution: null,
  weatherRevision: null, weatherStatus: "pending", weatherConditions: null,
  captureRevision: null, evidenceVersion: 0,
  trackLengthMeters: null, sourceSectorStarts: null,
};

const NO_SECTOR_LAYOUT: NonNullable<DashboardCaptureFacts["sectorLayout"]> = { status: "unavailable", key: "", sectorCount: 0, starts: [] };

function captureFromEvidence(evidence: DashboardCaptureFacts): PublishedCapture {
  const { duration, weather } = evidence;
  const layout = evidence.sectorLayout ?? NO_SECTOR_LAYOUT;
  const hasLayout = layout.status === "available";
  return {
    sectorLayoutKey: hasLayout ? layout.key : null, sectorCount: hasLayout ? layout.sectorCount : null, sectorStatus: layout.status,
    elapsedSeconds: duration.status === "available" ? duration.elapsedSeconds : null, durationStatus: duration.status,
    durationAttribution: dashboardDurationAttribution(duration.attribution),
    weatherRevision: weather.revision, weatherStatus: weather.status, weatherConditions: weather.conditions,
    captureRevision: evidence.captureRevision, evidenceVersion: DASHBOARD_PROCESSOR_VERSION,
    trackLengthMeters: evidence.trackLengthMeters, sourceSectorStarts: evidence.sourceSectorStarts,
  };
}

function parseStoredJson<T>(json: unknown): T | null {
  try { return json ? JSON.parse(String(json)) as T : null; }
  catch { return null; }
}

function sessionTrackLength(session: DbRow | null): number | null {
  const trackId = stringOrNull(session?.track_id);
  return session && trackId !== null ? getTrackLengthMeters(String(session.game_id), trackId) : null;
}

/** Sector layout and length belong to a track, so a changed track drops the published ones. */
function captureFromPublication(prior: DbRow, trackKey: string | null, session: DbRow | null): PublishedCapture {
  const sameTrack = stringOrNull(prior.track_key) === trackKey;
  const sectorLayoutKey = sameTrack ? stringOrNull(prior.sector_layout_key) : null;
  return {
    sectorLayoutKey, sectorCount: sectorLayoutKey ? nullableNumber(prior.sector_count) : null,
    sectorStatus: sectorLayoutKey ? "available" : String(prior.sector_status ?? "pending"),
    elapsedSeconds: nullableNumber(prior.elapsed_seconds), durationStatus: String(prior.duration_status ?? "pending"),
    durationAttribution: dashboardDurationAttribution(prior.duration_attribution_json),
    weatherRevision: stringOrNull(prior.weather_revision), weatherStatus: String(prior.weather_status ?? "pending"),
    weatherConditions: parseStoredJson<TrackConditions>(prior.weather_conditions_json),
    captureRevision: stringOrNull(prior.capture_revision), evidenceVersion: number(prior.evidence_version),
    trackLengthMeters: sameTrack ? nullableNumber(prior.track_length_meters) : sessionTrackLength(session),
    sourceSectorStarts: parseStoredJson<number[]>(prior.source_sector_starts_json),
  };
}

/** One session's contributions to the day, month, time-bucket and sector rollups. */
interface SessionContribution {
  gameId: string; carKey: string | null; trackKey: string | null;
  totals: LapTotals; firstLapAt: number | null; lastLapAt: number | null;
  days: Map<string, DayContribution>; timeBuckets: Map<number, TimeContribution>;
  sectors: (number | null)[];
}

function emptyLapTotals(): LapTotals {
  return {
    lap_count: 0, positive_laps: 0, valid_laps: 0, pace_laps: 0, driven_seconds: 0, valid_seconds: 0, pace_seconds: 0,
    best_lap_seconds: null, mean_lap_seconds: 0, m2_lap_seconds: 0,
    favourite_laps: 0, favourite_seconds: 0, distance_laps: 0, distance_meters: 0, podium_first: 0, podium_second: 0, podium_third: 0,
  };
}

function dayContributionAt({ days, gameId, carKey, trackKey }: SessionContribution, stampMs: number): DayContribution {
  const utcDay = new Date(stampMs).toISOString().slice(0, 10);
  let day = days.get(utcDay);
  if (!day) {
    day = { utc_day: utcDay, game_id: gameId, car_key: carKey ?? "", track_key: trackKey ?? "", ...emptyLapTotals() };
    days.set(utcDay, day);
  }
  return day;
}

function addPositiveLap(target: LapTotals | TimeContribution, time: number): void {
  target.positive_laps++;
  target.driven_seconds += time;
}
function addValidLap(target: LapTotals | TimeContribution, time: number): void {
  target.valid_laps++;
  target.valid_seconds += time;
}
function addPaceLap(target: LapTotals | TimeContribution, time: number): void {
  target.pace_laps++;
  target.pace_seconds += time;
}
/** Welford update; call after `addPaceLap` has counted the lap. */
function addPaceMoment(target: LapTotals, time: number): void {
  const mean = number(target.mean_lap_seconds);
  const delta = time - mean;
  const nextMean = mean + delta / target.pace_laps;
  target.mean_lap_seconds = nextMean;
  target.m2_lap_seconds = number(target.m2_lap_seconds) + delta * (time - nextMean);
}
function addFavouriteLap(target: LapTotals, time: number, trackLengthMeters: number | null): void {
  target.favourite_laps++;
  target.favourite_seconds += time;
  if (trackLengthMeters === null) return;
  target.distance_laps++;
  target.distance_meters! += trackLengthMeters;
}
function addSectorTimes(sectors: (number | null)[], sectorTimes: unknown): void {
  if (!sectors.length || sectorTimes == null) return;
  const times = parseStoredJson<unknown>(sectorTimes);
  if (!Array.isArray(times) || times.length !== sectors.length
    || !times.every((time) => typeof time === "number" && Number.isFinite(time) && time > 0)) return;
  for (let index = 0; index < sectors.length; index++) {
    const best = sectors[index] ?? null;
    sectors[index] = best === null ? times[index] : Math.min(best, times[index]);
  }
}

const lowest = (current: number | null, value: number): number => Math.min(current ?? value, value);
const highest = (current: number | null, value: number): number => Math.max(current ?? value, value);

function addLap(contribution: SessionContribution, lap: DbRow, trackLengthMeters: number | null): void {
  const { totals } = contribution;
  const stamp = number(lap.created_at_ms), time = number(lap.lap_time);
  if (!Number.isFinite(stamp)) throw new RangeError("Invalid dashboard lap timestamp");
  const day = dayContributionAt(contribution, stamp);
  const bucket = timeBucketAt(contribution.timeBuckets, contribution.gameId, stamp);
  totals.lap_count++;
  day.lap_count++;

  const flags = dashboardLapMetricFlags(time, number(lap.is_valid) === 1, stringOrNull(lap.invalid_reason));
  if (!flags.positive) return;
  addPositiveLap(totals, time);
  addPositiveLap(day, time);
  addPositiveLap(bucket, time);
  if (flags.favouriteEligible) {
    addFavouriteLap(totals, time, trackLengthMeters);
    addFavouriteLap(day, time, trackLengthMeters);
  }

  if (!flags.valid) return;
  addValidLap(totals, time);
  addValidLap(day, time);
  addValidLap(bucket, time);

  if (lap.classification != null && lap.classification !== "pace") return;
  addPaceLap(totals, time);
  addPaceLap(day, time);
  addPaceLap(bucket, time);
  addPaceMoment(totals, time);
  addPaceMoment(day, time);
  totals.best_lap_seconds = lowest(totals.best_lap_seconds, time);
  day.best_lap_seconds = lowest(day.best_lap_seconds, time);
  contribution.firstLapAt = lowest(contribution.firstLapAt, stamp);
  contribution.lastLapAt = highest(contribution.lastLapAt, stamp);
  addSectorTimes(contribution.sectors, lap.sector_times);
}

async function readSessionContribution(
  session: DbRow, identity: Pick<SessionContribution, "gameId" | "carKey" | "trackKey">, capture: PublishedCapture,
): Promise<SessionContribution> {
  const contribution: SessionContribution = {
    gameId: identity.gameId, carKey: identity.carKey, trackKey: identity.trackKey,
    totals: emptyLapTotals(), firstLapAt: null, lastLapAt: null, days: new Map(), timeBuckets: new Map(),
    sectors: capture.sectorLayoutKey && capture.sectorCount ? Array<number | null>(capture.sectorCount).fill(null) : [],
  };
  let lastLapId = 0;
  for (;;) {
    const page = await readClient.execute({ sql: `SELECT di.lap_id,di.created_at_ms,di.lap_time,di.is_valid,di.invalid_reason,di.classification,di.sector_times,
          l.driver_attribution_stints,l.source_clock_domain,l.source_lap_start_ms,l.source_lap_end_ms
        FROM dashboard_lap_index di JOIN laps l ON l.id=di.lap_id
        WHERE di.session_id=? AND di.lap_id>? ORDER BY di.lap_id LIMIT ?`, args: [number(session.id), lastLapId, LAP_PAGE_SIZE] });
    for (const lap of page.rows as unknown as DbRow[]) {
      lastLapId = number(lap.lap_id);
      if (dashboardLapAttribution(lap.driver_attribution_stints, session.driver_attribution_stints,
        lap.source_clock_domain, lap.source_lap_start_ms, lap.source_lap_end_ms) !== "Self") continue;
      addLap(contribution, lap, capture.trackLengthMeters);
    }
    if (page.rows.length < LAP_PAGE_SIZE) return contribution;
  }
}

function isPersonalSession(session: DbRow): boolean {
  return session.ownership === "mine" && session.cloud_import_origin == null && session.cloud_import_lap_id == null
    && (session.owner_user_id == null || session.owner_user_id === session.local_owner_user_id);
}
function isSelfDriven({ totals }: SessionContribution, session: DbRow | null, capture: PublishedCapture): boolean {
  return totals.lap_count > 0 || dashboardHasSelfStint(session?.driver_attribution_stints) || capture.durationAttribution?.selfObserved === true;
}

/** Finishing position of a confirmed, finished race; 0 without one. */
function confirmedRacePosition(session: DbRow): number {
  const isRace = session.session_type != null && String(session.session_type).trim().toLowerCase().startsWith("race");
  if (!isRace || session.outcome_status !== "confirmed" || session.classification !== "finished") return 0;
  const position = number(session.finishing_position);
  return Number.isInteger(position) && position > 0 ? position : 0;
}
function addPodium(target: LapTotals | TimeContribution, position: number): void {
  if (position === 1) target.podium_first++;
  else if (position === 2) target.podium_second++;
  else if (position === 3) target.podium_third++;
}

function isCandidateCurrent(state: DbRow, candidate: DashboardPublicationCandidate, sessionExists: boolean): boolean {
  return number(state.source_revision) === candidate.sourceRevision
    && number(state.published_revision) === candidate.publishedRevision
    && number(state.capture_dirty) === Number(candidate.captureDirty)
    && number(state.capture_ready) === Number(candidate.captureReady)
    && number(state.metadata_dirty) === Number(candidate.metadataDirty)
    && number(state.deleted) === Number(candidate.deleted)
    && sessionExists !== candidate.deleted;
}
function isPublished(state: DbRow, revision: number): boolean {
  return number(state.published_revision) === revision && number(state.processor_version) === DASHBOARD_PROCESSOR_VERSION
    && number(state.metadata_dirty) === 0 && number(state.capture_dirty) === 0 && number(state.deleted) === 0;
}

async function removePublishedContribution(tx: DashboardTransaction, sessionId: number): Promise<void> {
  const oldDays = await tx.execute({ sql: "SELECT * FROM dashboard_session_days WHERE session_id=?", args: [sessionId] });
  for (const row of oldDays.rows as unknown as DayContribution[]) { await adjustDayEntity(tx, row, -1); await adjustMonthEntity(tx, row, -1); }
  const oldBuckets = await tx.execute({ sql: "SELECT * FROM dashboard_session_time_buckets WHERE session_id=?", args: [sessionId] });
  for (const row of oldBuckets.rows as unknown as TimeContribution[]) await adjustTimeBucket(tx, row, -1);
  for (const table of ["dashboard_session_summaries", "dashboard_session_days", "dashboard_session_sectors", "dashboard_session_time_buckets"]) {
    await tx.execute({ sql: `DELETE FROM ${table} WHERE session_id=?`, args: [sessionId] });
  }
}

interface SessionPublication {
  sessionId: number; revision: number; session: DbRow; createdAtMs: number; racePosition: number;
  capture: PublishedCapture; contribution: SessionContribution;
}
async function insertSessionSummary(tx: DashboardTransaction, publication: SessionPublication): Promise<void> {
  const { sessionId, revision, session, capture, contribution } = publication;
  const { totals } = contribution;
  await tx.execute({
    sql: `INSERT INTO dashboard_session_summaries(session_id,source_revision,processor_version,game_id,created_at_ms,car_key,track_key,car_id,track_id,session_type,lap_count,positive_laps,valid_laps,driven_seconds,valid_seconds,pace_laps,pace_seconds,valid_mean_seconds,valid_m2_seconds,best_lap_seconds,first_lap_at_ms,last_lap_at_ms,favourite_laps,favourite_seconds,distance_laps,distance_meters,track_length_meters,elapsed_seconds,duration_status,sector_layout_key,sector_count,source_sector_starts_json,sector_status,podium_position,podium_status,capture_revision,weather_revision,weather_status,weather_conditions_json,evidence_version,duration_attribution_json)
          VALUES (${Array(41).fill("?").join(",")})`,
    args: [sessionId,revision,DASHBOARD_PROCESSOR_VERSION,contribution.gameId,publication.createdAtMs,contribution.carKey,contribution.trackKey,
      stringOrNull(session.car_id),stringOrNull(session.track_id),stringOrNull(session.session_type),
      totals.lap_count,totals.positive_laps,totals.valid_laps,totals.driven_seconds,totals.valid_seconds,totals.pace_laps,totals.pace_seconds,
      // `valid_mean_seconds` / `valid_m2_seconds` persist pace-only moments; valid_laps stays quality-based.
      totals.pace_laps ? totals.mean_lap_seconds : null,totals.pace_laps ? totals.m2_lap_seconds : null,
      totals.best_lap_seconds,contribution.firstLapAt,contribution.lastLapAt,
      totals.favourite_laps,totals.favourite_seconds,totals.distance_laps,totals.distance_laps ? totals.distance_meters : null,
      capture.trackLengthMeters,capture.elapsedSeconds,capture.durationStatus,capture.sectorLayoutKey,capture.sectorCount,
      capture.sourceSectorStarts ? JSON.stringify(capture.sourceSectorStarts) : null,capture.sectorStatus,
      publication.racePosition,session.outcome_status === "confirmed" ? "confirmed" : "unavailable",
      capture.captureRevision,capture.weatherRevision,capture.weatherStatus,
      capture.weatherConditions ? JSON.stringify(capture.weatherConditions) : null,capture.evidenceVersion,
      capture.durationAttribution ? JSON.stringify(capture.durationAttribution) : null],
  });
}
async function insertSessionContribution(tx: DashboardTransaction, { sessionId, capture, contribution }: SessionPublication): Promise<void> {
  for (const row of contribution.days.values()) {
    await tx.execute({ sql: `INSERT INTO dashboard_session_days(session_id,utc_day,game_id,car_key,track_key,lap_count,positive_laps,valid_laps,driven_seconds,valid_seconds,pace_laps,pace_seconds,best_lap_seconds,mean_lap_seconds,m2_lap_seconds,favourite_laps,favourite_seconds,distance_laps,distance_meters,podium_first,podium_second,podium_third)
          VALUES (${Array(22).fill("?").join(",")})`,
      args: [sessionId,row.utc_day,row.game_id,row.car_key,row.track_key,row.lap_count,row.positive_laps,row.valid_laps,row.driven_seconds,row.valid_seconds,row.pace_laps,row.pace_seconds,
        row.best_lap_seconds,row.pace_laps ? row.mean_lap_seconds : null,row.pace_laps ? row.m2_lap_seconds : null,row.favourite_laps,row.favourite_seconds,row.distance_laps,
        row.distance_laps ? row.distance_meters : null,row.podium_first,row.podium_second,row.podium_third] });
    await adjustDayEntity(tx, row, 1);
    await adjustMonthEntity(tx, row, 1);
  }
  for (const row of contribution.timeBuckets.values()) {
    await tx.execute({ sql: `INSERT INTO dashboard_session_time_buckets(session_id,bucket_start_ms,game_id,valid_laps,pace_laps,positive_laps,driven_seconds,valid_seconds,pace_seconds,podium_first,podium_second,podium_third)
          VALUES (${Array(12).fill("?").join(",")})`, args: [sessionId,row.bucket_start_ms,row.game_id,row.valid_laps,row.pace_laps,row.positive_laps,row.driven_seconds,row.valid_seconds,row.pace_seconds,row.podium_first,row.podium_second,row.podium_third] });
    await adjustTimeBucket(tx, row, 1);
  }
  const { sectors } = contribution;
  if (!sectors.every((best): best is number => best !== null)) return;
  for (let i = 0; i < sectors.length; i++) {
    await tx.execute({ sql: "INSERT INTO dashboard_session_sectors(session_id,layout_key,sector_index,best_seconds) VALUES (?,?,?,?)", args: [sessionId,capture.sectorLayoutKey,i,sectors[i]!] });
  }
}

function dashboardIdentity(session: DbRow | null): Pick<SessionContribution, "gameId" | "carKey" | "trackKey"> {
  if (!session) return { gameId: "", carKey: null, trackKey: null };
  const gameId = String(session.game_id);
  return {
    gameId,
    carKey: dashboardCarIdentity(gameId as GameId, stringOrNull(session.car_id)),
    trackKey: dashboardTrackIdentity(gameId as GameId, stringOrNull(session.track_id)),
  };
}

/** Build exact session/day/time contributions, then atomically replace them iff candidate revision remains current. */
export async function publishDashboardSession(
  candidate: DashboardPublicationCandidate,
  evidence?: DashboardCaptureFacts,
  options: { metadataOnly?: boolean } = {},
  hooks: DashboardPublicationHooks = {},
): Promise<boolean> {
  await hooks.candidatePrepared?.(candidate.sessionId, candidate);
  const { sessionId, sourceRevision: revision, session } = candidate;
  if (evidence && !isUsableCaptureEvidence(evidence, revision)) {
    throw new RangeError("Invalid or stale dashboard capture evidence");
  }
  const priorResult = await readClient.execute({ sql: "SELECT * FROM dashboard_session_summaries WHERE session_id=?", args: [sessionId] });
  const prior = priorResult.rows[0] as DbRow | undefined;
  const identity = dashboardIdentity(session);

  let capture = PENDING_CAPTURE;
  if (evidence) capture = captureFromEvidence(evidence);
  else if (prior && !candidate.captureDirty) capture = captureFromPublication(prior, identity.trackKey, session);

  const isIncluded = session !== null && !candidate.deleted && isPersonalSession(session);
  const contribution = isIncluded ? await readSessionContribution(session, identity, capture) : null;
  const createdAtMs = session ? timestamp(session.created_at) : 0;
  const racePosition = session ? confirmedRacePosition(session) : 0;
  if (contribution && racePosition > 0 && isSelfDriven(contribution, session, capture)) {
    addPodium(dayContributionAt(contribution, createdAtMs), racePosition);
    addPodium(timeBucketAt(contribution.timeBuckets, identity.gameId, createdAtMs), racePosition);
  }

  const published = await withDatabaseTransaction(client, async (tx) => {
    await hooks.transactionOpen?.(sessionId);
    const latest = await tx.execute({ sql: "SELECT source_revision, metadata_dirty, capture_dirty, capture_ready, published_revision, processor_version, deleted FROM dashboard_summary_state WHERE session_id=?", args: [sessionId] });
    const currentState = latest.rows[0] as DbRow | undefined;
    const exists = await tx.execute({ sql: "SELECT 1 AS present FROM sessions WHERE id=?", args: [sessionId] });
    if (!currentState || !isCandidateCurrent(currentState, candidate, exists.rows.length !== 0)) return false;
    const currentPriorResult = await tx.execute({ sql: `SELECT p.*, ${CAPTURE_BASELINE_SQL} AS publication_baseline FROM dashboard_session_summaries p WHERE session_id=?`, args: [sessionId] });
    const currentPrior = currentPriorResult.rows[0] as DbRow | undefined;
    if (stringOrNull(currentPrior?.publication_baseline) !== candidate.publicationBaseline || Boolean(currentPrior) !== Boolean(prior)
      || CAPTURE_BASELINE_FIELDS.some((field) => currentPrior?.[field] !== prior?.[field])) return false;
    if (contribution && isPublished(currentState, revision)) return true;

    await removePublishedContribution(tx, sessionId);
    if (session && contribution) {
      const publication: SessionPublication = { sessionId, revision, session, createdAtMs, racePosition, capture, contribution };
      await insertSessionSummary(tx, publication);
      await insertSessionContribution(tx, publication);
    }
    const evidenceReady = candidate.deleted || !candidate.captureDirty || (!!evidence && evidence.duration.status !== "pending"
      && evidence.weather.status !== "pending" && evidence.sectorLayout?.status !== "pending");
    const captureSettled = evidenceReady && !options.metadataOnly ? 1 : 0;
    await tx.execute({
      sql: `UPDATE dashboard_summary_state SET published_revision=?,processor_version=?,metadata_dirty=0,
        capture_dirty=CASE WHEN ? THEN 0 ELSE capture_dirty END,capture_ready=CASE WHEN ? THEN 1 ELSE capture_ready END,
        deleted=?,last_success_at=CASE WHEN ? THEN datetime('now') ELSE last_success_at END,
        retry_count=0,next_retry_at=NULL,last_error_code=NULL,updated_at=datetime('now') WHERE session_id=? AND source_revision=?`,
      args: [revision,DASHBOARD_PROCESSOR_VERSION,captureSettled,captureSettled,candidate.deleted ? 1 : 0,evidenceReady ? 1 : 0,sessionId,revision],
    });
    await hooks.beforeCommit?.(sessionId);
    return true;
  }, { signal: hooks.signal });
  if (!published) return false;
  await hooks.afterCommit?.(sessionId);
  dashboardPublicationNotifier?.();
  return true;
}
