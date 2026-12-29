import type { DriverSpread } from "@raceiq/shared/racing/driver-profile/corners";

/** An eligible lap as SQLite describes it now. `older` laps only feed the trend. */
export interface CornerQueryLap {
  lapId: number;
  sessionId: number;
  carId: string;
  trackId: string;
  window: "current" | "previous" | "older";
  /** Recording time in days since 1970. */
  day: number;
}

export interface CornerTurnRow {
  carId: string;
  trackId: string;
  cornerIndex: number;
  cornerLabel: string;
  passes: number;
  sessions: number;
  timeSpreadS: DriverSpread;
  minSpeedMps: DriverSpread;
  minSpeedSpreadMps: DriverSpread;
  brakeReleaseSpreadM: DriverSpread;
  throttlePickupSpreadM: DriverSpread;
  minSpeedTrendMpsPer30d: number | null;
}

export interface CornerQueryResult {
  measuredLaps: number;
  /** Turns with a current time spread, largest first. */
  turns: CornerTurnRow[];
  throttleRampS: DriverSpread;
  /** Spread between laps, per car and track. */
  steering: DriverSpread[];
}

const MIN_PASS_FRAMES = 5;
/** Share of the turn's usual driven length a pass must cover. */
const MIN_PASS_LENGTH = 0.8;
const MIN_PASSES = 5;
const MIN_SESSIONS = 2;
const MIN_STEERING_LAPS = 5;
const TREND_MIN_PASSES = 10;
const TREND_MIN_SESSIONS = 3;
const TREND_MIN_DAYS = 14;
const TREND_DAYS = 30;
const STEERING_BUCKETS_PER_S = 10;

const READ_COLUMNS = ["lap_id", "t_s", "dt_s", "corner_index", "corner_label", "corner_phase", "speed_mps", "throttle", "steer", "distance_m"];

/** Decodes every column the queries read, so a damaged file fails here on its own. */
export const CHECK_FILES_SQL = `SELECT ${READ_COLUMNS.map((column) => `max(${column})`).join(", ")} FROM read_parquet($files)`;

export const PASS_TABLE_SQL = `
CREATE OR REPLACE TEMP TABLE pass AS
WITH raw AS (
  SELECT l.car_id, l.track_id, l.session_id, l.lap_id, l.win, l.day, f.corner_index,
         any_value(f.corner_label) AS label,
         sum(f.dt_s) AS time_s,
         min(f.speed_mps)::DOUBLE AS min_speed,
         (max(f.distance_m) - min(f.distance_m))::DOUBLE AS length_m,
         (max(f.distance_m) FILTER (f.corner_phase = 'entry') - min(f.distance_m))::DOUBLE AS brake_release_m,
         (min(f.distance_m) FILTER (f.corner_phase = 'exit') - min(f.distance_m))::DOUBLE AS throttle_pickup_m,
         (min(f.t_s) FILTER (f.corner_phase = 'exit' AND f.throttle >= 0.9)
           - min(f.t_s) FILTER (f.corner_phase = 'exit'))::DOUBLE AS throttle_ramp_s
  FROM read_parquet($files) f JOIN eligible l USING (lap_id)
  WHERE f.corner_index IS NOT NULL
  GROUP BY l.car_id, l.track_id, l.session_id, l.lap_id, l.win, l.day, f.corner_index
  HAVING count(*) >= ${MIN_PASS_FRAMES}
), sized AS (
  SELECT *, median(length_m) OVER (PARTITION BY car_id, track_id, corner_index) AS usual_length_m FROM raw
)
SELECT * EXCLUDE (length_m, usual_length_m) FROM sized WHERE length_m >= ${MIN_PASS_LENGTH} * usual_length_m`;

type ComparedWindow = "current" | "previous";
const WINDOWS: readonly ComparedWindow[] = ["current", "previous"];

/** Null unless the window has enough passes and sessions that measured `metric`. */
function whenMeasured(metric: string, win: ComparedWindow, value: string): string {
  const measured = `FILTER (win = '${win}' AND ${metric} IS NOT NULL)`;
  return `CASE WHEN count(*) ${measured} >= ${MIN_PASSES} AND count(DISTINCT session_id) ${measured} >= ${MIN_SESSIONS} THEN ${value} END`;
}

const quantile = (metric: string, win: ComparedWindow, share: number) => `quantile_cont(${metric}, ${share}) FILTER (win = '${win}')`;
const interquartile = (metric: string, win: ComparedWindow) => `${quantile(metric, win, 0.75)} - ${quantile(metric, win, 0.25)}`;

const spreads = (metric: string, name: string) => WINDOWS.map((win) => `${whenMeasured(metric, win, interquartile(metric, win))} AS ${name}_${win}`).join(",\n  ");
const medians = (metric: string, name: string) => WINDOWS.map((win) => `${whenMeasured(metric, win, quantile(metric, win, 0.5))} AS ${name}_${win}`).join(",\n  ");

export const TURNS_SQL = `
SELECT * FROM (SELECT car_id, track_id, corner_index, any_value(label) AS label,
  (count(*) FILTER (win = 'current'))::INTEGER AS passes,
  (count(DISTINCT session_id) FILTER (win = 'current'))::INTEGER AS sessions,
  ${spreads("time_s", "time_spread")},
  ${medians("min_speed", "min_speed")},
  ${spreads("min_speed", "min_speed_spread")},
  ${spreads("brake_release_m", "brake_release")},
  ${spreads("throttle_pickup_m", "throttle_pickup")},
  CASE WHEN count(min_speed) >= ${TREND_MIN_PASSES}
        AND count(DISTINCT session_id) FILTER (min_speed IS NOT NULL) >= ${TREND_MIN_SESSIONS}
        AND max(day) FILTER (min_speed IS NOT NULL) - min(day) FILTER (min_speed IS NOT NULL) >= ${TREND_MIN_DAYS}
       THEN regr_slope(min_speed, day) * ${TREND_DAYS} END AS min_speed_trend
FROM pass GROUP BY car_id, track_id, corner_index)
WHERE time_spread_current IS NOT NULL
ORDER BY time_spread_current DESC, passes DESC, car_id, track_id, corner_index`;

export const PASS_TOTALS_SQL = `
SELECT (count(DISTINCT lap_id) FILTER (win = 'current'))::INTEGER AS measured_laps,
  ${medians("throttle_ramp_s", "throttle_ramp")}
FROM pass`;

export const STEERING_SQL = `
WITH bucketed AS (
  -- The offset keeps a single-precision time such as 0.7 s in its own bucket.
  SELECT l.car_id, l.track_id, l.lap_id, l.win, f.corner_index,
         floor(f.t_s::DOUBLE * ${STEERING_BUCKETS_PER_S} + 0.001)::INTEGER AS bucket, avg(f.steer) AS steer
  FROM read_parquet($files) f JOIN eligible l USING (lap_id)
  WHERE f.corner_index IS NOT NULL AND f.steer IS NOT NULL AND l.win <> 'older'
  GROUP BY l.car_id, l.track_id, l.lap_id, l.win, f.corner_index, bucket
), stepped AS (
  SELECT *, lead(steer) OVER turn AS next_steer, lead(bucket) OVER turn AS next_bucket
  FROM bucketed WINDOW turn AS (PARTITION BY lap_id, corner_index ORDER BY bucket)
), lap AS (
  SELECT car_id, track_id, win, lap_id, avg(abs(next_steer - steer)) * ${STEERING_BUCKETS_PER_S} AS movement
  FROM stepped WHERE next_bucket = bucket + 1
  GROUP BY car_id, track_id, win, lap_id
)
SELECT ${WINDOWS.map((win) => `CASE WHEN count(*) FILTER (win = '${win}') >= ${MIN_STEERING_LAPS} THEN ${interquartile("movement", win)} END AS spread_${win}`).join(",\n  ")}
FROM lap GROUP BY car_id, track_id`;

type Row = Record<string, unknown>;

const measuredNumber = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const spread = (row: Row, name: string): DriverSpread => ({ current: measuredNumber(row[`${name}_current`]), previous: measuredNumber(row[`${name}_previous`]) });

export function readTurnRow(row: Row): CornerTurnRow {
  return {
    carId: String(row.car_id),
    trackId: String(row.track_id),
    cornerIndex: Number(row.corner_index),
    cornerLabel: String(row.label),
    passes: Number(row.passes),
    sessions: Number(row.sessions),
    timeSpreadS: spread(row, "time_spread"),
    minSpeedMps: spread(row, "min_speed"),
    minSpeedSpreadMps: spread(row, "min_speed_spread"),
    brakeReleaseSpreadM: spread(row, "brake_release"),
    throttlePickupSpreadM: spread(row, "throttle_pickup"),
    minSpeedTrendMpsPer30d: measuredNumber(row.min_speed_trend),
  };
}

export function readPassTotals(row: Row): Pick<CornerQueryResult, "measuredLaps" | "throttleRampS"> {
  return { measuredLaps: Number(row.measured_laps), throttleRampS: spread(row, "throttle_ramp") };
}

export const readSteeringRow = (row: Row): DriverSpread => spread(row, "spread");
