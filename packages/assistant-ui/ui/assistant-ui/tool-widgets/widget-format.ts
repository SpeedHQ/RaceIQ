import { getLocale } from "@raceiq/client-platform/runtime";

/** A time difference with its sign, such as `-0.400 s`; zero has no sign. */
export function formatDelta(seconds: number): string {
  return `${new Intl.NumberFormat(getLocale(), { minimumFractionDigits: 3, maximumFractionDigits: 3, signDisplay: "exceptZero" }).format(seconds)} s`;
}

export function formatSeconds(seconds: number): string {
  return new Intl.NumberFormat(getLocale(), { minimumFractionDigits: 3, maximumFractionDigits: 3 }).format(seconds);
}

export function formatValue(value: number, digits?: number): string {
  return new Intl.NumberFormat(getLocale(), { minimumFractionDigits: digits ?? 0, maximumFractionDigits: digits ?? 3 }).format(value);
}

export function formatMetres(metres: number): string {
  return `${formatValue(Math.round(metres * 10) / 10)} m`;
}
