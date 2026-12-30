/** Shown wherever a value is missing, so every table and widget uses the same placeholder. */
export const EMPTY_VALUE = "—";

/** `+0.123 s`, `−0.123 s`, `0.000 s`; a rounded zero carries no sign. */
export function formatSignedSeconds(value: number | null | undefined, digits = 3): string {
  if (value == null || !Number.isFinite(value)) return EMPTY_VALUE;
  const magnitude = Math.abs(value).toFixed(digits);
  const sign = Number(magnitude) === 0 ? "" : value > 0 ? "+" : "−";
  return `${sign}${magnitude} s`;
}
