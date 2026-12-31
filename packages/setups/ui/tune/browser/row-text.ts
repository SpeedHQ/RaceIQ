import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import type { TuneRow } from "./types";

const CATEGORY_LABELS: Record<string, () => string> = {
  circuit: m.tune_category_circuit,
  wet: m.tune_category_wet,
  "low-drag": m.tune_category_low_drag,
  stable: m.tune_category_stable,
  "track-specific": m.tune_category_track_specific,
  dry: m.f1setup_dry,
  race: m.setup_tune_category_race,
  qualifying: m.setup_tune_category_qualifying,
  safe: m.setup_tune_category_safe,
  endurance: m.setup_tune_category_endurance,
};

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category]?.() ?? category;
}

export function lapCountLabel(count: number): string {
  if (count === 0) return m.review_no_laps_yet();
  return count === 1 ? m.sessions_lap_count_one() : m.sessions_lap_count({ count });
}

export function setupCountLabel(count: number): string {
  return count === 1 ? m.setup_count_one() : m.setup_count({ count });
}

export function sectorTimeLabel(seconds: number): string {
  return seconds < 60 ? seconds.toFixed(3) : formatLapTime(seconds);
}

export function joinFacts(facts: readonly (string | null | undefined | false)[]): string {
  return facts.filter(Boolean).join(" · ");
}

export function trackLabel(row: TuneRow, trackNames: Record<string, string>): string {
  return row.trackId == null ? m.setup_any_track() : trackNames[row.trackId] ?? row.trackId;
}

/** The setup's own name often is its author's; it is not said twice. */
export function authorLabel(row: TuneRow): string | null {
  return row.author && row.author !== row.name ? row.author : null;
}
