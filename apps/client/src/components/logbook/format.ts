import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { daysAgo } from "./derive";

/** The distance half of `useUnits()`; `distance` takes metres. */
interface DistanceUnits {
  distance: (meters: number) => number;
  distanceLabel: string;
}

export function formatAgo(createdAt: string): string {
  const days = daysAgo(createdAt, new Date());
  if (days === 0) return m.home_period_today();
  if (days === 1) return m.logbook_yesterday();
  if (days < 7) return m.logbook_days_ago({ days: String(days) });
  if (days < 14) return m.logbook_last_week();
  return m.logbook_weeks_ago({ weeks: String(Math.floor(days / 7)) });
}

export function formatCount(count: number, one: () => string, many: (input: { count: string }) => string): string {
  return count === 1 ? one() : many({ count: String(count) });
}

export const lapCount = (count: number) => formatCount(count, m.logbook_lap_count_one, m.logbook_lap_count);
export const visitCount = (count: number) => formatCount(count, m.logbook_visit_count_one, m.logbook_visit_count);

export function cornerText(cornerCount: number | null): string {
  return cornerCount ? formatCount(cornerCount, m.logbook_corner_count_one, m.logbook_corner_count) : m.logbook_corners_not_mapped();
}

/** `undefined` when the length is unknown. */
export function formatTrackLength(lengthKm: number, units: DistanceUnits): string | undefined {
  return lengthKm > 0 ? `${units.distance(lengthKm * 1000).toFixed(2)} ${units.distanceLabel}` : undefined;
}

export function formatDrivenDistance(km: number, units: DistanceUnits): string {
  return `${Math.round(units.distance(km * 1000))} ${units.distanceLabel}`;
}

const VENUE_NAMES: Record<string, string> = {
  "Brand Hatch": "Brands Hatch",
  "Le Mans - Circuit International de la Sarthe": "Circuit de la Sarthe",
  "Daytona Intl Speedway": "Daytona International Speedway",
};

/** Forza's catalog misspells some venues, but its names are lookup keys elsewhere, so only the display changes. */
export function withDisplayName(track: TrackInfo): TrackInfo {
  return { ...track, name: VENUE_NAMES[track.name] ?? track.name, variant: track.variant.replace(/^Tor /, "") };
}

/** For a phrase used inside a line. German nouns keep their capital. */
export function midSentence(text: string): string {
  const locale = getLocale();
  return locale === "de" ? text : text.charAt(0).toLocaleLowerCase(locale) + text.slice(1);
}
