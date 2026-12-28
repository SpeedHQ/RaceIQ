import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { DashboardRecentSession } from "@raceiq/shared/racing/sessions/dashboard";

export const NO_VALUE = "—";
const DAY_MS = 86_400_000;

/** "24 min", "2 h 24 min", and whole hours from ten hours up. */
export function formatDriven(seconds: number): string {
  const total = Math.round(seconds / 60);
  if (total < 60) return m.home_dash_minutes({ minutes: total });
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours < 10 && minutes > 0
    ? m.home_dash_hours_minutes({ hours, minutes })
    : m.home_dash_hours({ hours: Math.round(total / 60).toLocaleString(getLocale()) });
}

export const lapsLabel = (count: number) => count === 1 ? m.home_dash_fact_lap() : m.home_dash_fact_laps();
export const sessionsLabel = (count: number) => count === 1 ? m.home_dash_fact_session() : m.home_dash_fact_sessions();
export const tracksLabel = (count: number) => count === 1 ? m.home_dash_fact_track() : m.home_dash_fact_tracks();

/** "1 lap", "24 laps". */
export const formatLaps = (count: number) => count === 1 ? `1 ${m.home_dash_fact_lap()}` : m.home_dash_laps_count({ count: formatCount(count) });

export function formatCount(value: number): string {
  return Math.round(value).toLocaleString(getLocale());
}

export function formatDistance(meters: number | null | undefined, imperial: boolean, digits = 0): string {
  if (meters == null) return NO_VALUE;
  const value = meters / (imperial ? 1609.344 : 1000);
  return `${value.toLocaleString(getLocale(), { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${imperial ? "mi" : "km"}`;
}

/** The fact row of a single free-roam run. */
export function runFacts(run: NonNullable<DashboardRecentSession["run"]>, imperial: boolean, distanceDigits = 0): (readonly [string, string])[] {
  return [
    [lapsLabel(1), formatCount(1)],
    [m.home_dash_fact_clean(), `${run.isValid ? 1 : 0} / 1`],
    [m.home_dash_fact_distance(), formatDistance(run.distanceM, imperial, distanceDigits)],
    [m.home_dash_fact_on_track(), formatDriven(run.lapTime)],
  ];
}

export function formatPercent(fraction: number | null | undefined): string {
  return fraction == null ? NO_VALUE : `${Math.round(fraction * 100)}%`;
}

export function formatSector(seconds: number): string {
  if (seconds <= 0) return NO_VALUE;
  return seconds < 60 ? seconds.toFixed(3) : formatLapTime(seconds);
}

export function formatBestLap(seconds: number | null | undefined): string {
  return seconds == null || seconds <= 0 ? NO_VALUE : formatLapTime(seconds);
}

/** "Today", "Yesterday", a weekday inside the last week, then "2 weeks ago" and so on. */
export function formatDay(instant: string, now = new Date()): string {
  const date = parseUtcTimestamp(instant);
  const midnight = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  const days = Math.round((midnight(now) - midnight(date)) / DAY_MS);
  const locale = getLocale();
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const text = days < 2 ? relative.format(-Math.max(0, days), "day")
    : days < 7 ? new Intl.DateTimeFormat(locale, { weekday: "long" }).format(date)
    : days < 30 ? relative.format(-Math.floor(days / 7), "week")
    : days < 365 ? relative.format(-Math.floor(days / 30), "month")
    : relative.format(-Math.floor(days / 365), "year");
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}

export function formatTimeOfDay(instant: string): string {
  return new Intl.DateTimeFormat(getLocale(), { timeStyle: "short" }).format(parseUtcTimestamp(instant));
}

/** Lower-cased day plus clock time, for use inside a sentence: "today at 18:45". */
export function formatDayTime(instant: string, now = new Date()): string {
  const locale = getLocale();
  const date = parseUtcTimestamp(instant);
  const day = formatDay(instant, now);
  const isWeekday = day === new Intl.DateTimeFormat(locale, { weekday: "long" }).format(date);
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(date);
  return m.home_dash_latest_at({ day: isWeekday ? day : day.toLocaleLowerCase(locale), time });
}

/** Label as it reads inside a sentence; German nouns keep their capital. */
export function inSentence(label: string): string {
  const locale = getLocale();
  return locale === "de" ? label : label.charAt(0).toLocaleLowerCase(locale) + label.slice(1);
}

function sessionTypeLabel(type: string | null): string {
  const kind = type?.trim().toLowerCase() ?? "";
  if (kind === "test-day" || kind.startsWith("practice")) return m.home_insights_session_practice();
  if (kind.startsWith("quali") || kind.includes("sprint-shootout")) return m.home_insights_session_qualifying();
  if (kind.startsWith("race")) return m.home_insights_session_race();
  if (!kind || kind === "unknown") return NO_VALUE;
  return kind.replace(/[-_]/g, " ").replace(/^./, (letter) => letter.toUpperCase());
}

/** "Race, 2nd" when a finishing position is confirmed; positions off the podium read "P4". */
export function sessionResultLabel(type: string | null, position: number | null): string {
  const label = sessionTypeLabel(type);
  if (position == null) return label;
  const podium = [m.home_insights_podiums_first, m.home_insights_podiums_second, m.home_insights_podiums_third][position - 1];
  return m.home_dash_position({ type: label, position: podium?.() ?? `P${position}` });
}
