import * as m from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { DriverTrait, DriverTraitId, DriverTraitUnavailableReason } from "@raceiq/shared/racing/driver-profile/overview";

export function formatNumber(value: number, digits = 0): string {
  return value.toLocaleString(getLocale(), { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export function formatDate(value: string): string {
  const date = parseUtcTimestamp(value);
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleDateString(getLocale());
}

const TRAIT_NAMES: Record<DriverTraitId, () => string> = {
  braking: m.driver_trait_braking,
  "trail-braking": m.driver_trait_trail_braking,
  throttle: m.driver_trait_throttle,
  consistency: m.driver_consistency,
  "tyre-management": m.driver_trait_tyre_management,
  racecraft: m.driver_trait_racecraft,
};

export function traitName(id: DriverTraitId): string {
  return TRAIT_NAMES[id]();
}

const REASONS: Record<DriverTraitUnavailableReason, () => string> = {
  "not-enough-evidence": m.driver_reason_not_enough_evidence,
  "not-analysed": m.driver_reason_not_analysed,
  "unsupported-by-game": m.driver_reason_unsupported,
};

function reasonText(trait: DriverTrait): string {
  return REASONS[trait.unavailableReason ?? "not-enough-evidence"]();
}

export function changeMark(delta: number | null): string {
  if (delta === null) return m.driver_new();
  if (delta === 0) return "±0";
  return `${delta > 0 ? "▲" : "▼"} ${formatNumber(Math.abs(delta))}`;
}

export function changeText(delta: number | null): string {
  if (delta === null) return m.driver_new();
  if (delta === 0) return m.driver_strength_unchanged();
  const points = formatNumber(Math.abs(delta));
  if (delta > 0) return delta === 1 ? m.driver_strength_up_one() : m.driver_strength_up_other({ points });
  return delta === -1 ? m.driver_strength_down_one() : m.driver_strength_down_other({ points });
}

function changeSpoken(delta: number | null): string {
  if (delta === null) return m.driver_new();
  if (delta === 0) return m.driver_change_none();
  const points = formatNumber(Math.abs(delta));
  return delta > 0 ? m.driver_change_up({ points }) : m.driver_change_down({ points });
}

export function traitSpoken(trait: DriverTrait): string {
  const name = traitName(trait.id);
  if (trait.current.score === null) return m.driver_trait_summary_unmeasured({ trait: name, reason: reasonText(trait) });
  return m.driver_trait_summary({ trait: name, score: formatNumber(trait.current.score), change: changeSpoken(trait.delta) });
}

export type Tone = "good" | "bad" | "neutral";

export const TONE_TEXT: Record<Tone, string> = { good: "text-severity-nominal", bad: "text-severity-critical", neutral: "text-app-text-muted" };

export function changeTone(trait: DriverTrait): Tone {
  if (trait.id === "trail-braking" || trait.delta === null || trait.delta === 0) return "neutral";
  return trait.delta > 0 ? "good" : "bad";
}
