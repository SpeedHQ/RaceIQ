import { formatLapTime } from "@raceiq/client-platform/format/format";

/** The app's English copy is British, so English dates are too. */
function dateLocale(locale: string): string {
  return locale === "en" ? "en-GB" : locale;
}

export function formatTime(date: Date, locale: string): string {
  return date.toLocaleTimeString(dateLocale(locale), { hour: "2-digit", minute: "2-digit" });
}

export function formatDay(date: Date, locale: string, style: "long" | "short"): string {
  const today = new Date();
  const daysAgo = Math.round((Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) - Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())) / 86_400_000);
  if (daysAgo === 0 || daysAgo === 1) {
    const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(-daysAgo, "day");
    return relative.charAt(0).toLocaleUpperCase(locale) + relative.slice(1);
  }
  const year = date.getFullYear() === today.getFullYear() ? undefined : "numeric";
  return date.toLocaleDateString(dateLocale(locale), style === "long" ? { weekday: "long", day: "numeric", month: "long", year } : { day: "numeric", month: "short", year });
}

const ENGLISH_ORDINALS: Partial<Record<Intl.LDMLPluralRule, string>> = { one: "st", two: "nd", few: "rd" };

export function formatPosition(position: number, locale: string): string {
  if (locale !== "en") return `P${position}`;
  return `${position}${ENGLISH_ORDINALS[new Intl.PluralRules("en", { type: "ordinal" }).select(position)] ?? "th"}`;
}

export function formatList(items: string[], locale: string): string {
  return new Intl.ListFormat(dateLocale(locale), { type: "conjunction" }).format(items);
}

export function formatSectorTime(seconds: number): string {
  return seconds < 60 ? seconds.toFixed(3) : formatLapTime(seconds);
}
