import * as m from "@raceiq/client-platform/messages";
import type { DriverTrait, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";
import { formatDate, formatNumber } from "./format";

type SampleUnit = DriverTrait["sampleUnit"];
type Amount = { count: string };

export const WHAT_LOWERS: Record<DriverTraitId, () => string> = {
  braking: m.driver_lowers_braking,
  "trail-braking": m.driver_lowers_trail_braking,
  throttle: m.driver_lowers_throttle,
  consistency: m.driver_lowers_consistency,
  "tyre-management": m.driver_lowers_tyre_management,
  racecraft: m.driver_lowers_racecraft,
};

const NEEDED: Record<SampleUnit, { one: () => string; other: (amount: Amount) => string }> = {
  laps: { one: m.driver_need_laps_one, other: m.driver_need_laps_other },
  sessions: { one: m.driver_need_sessions_one, other: m.driver_need_sessions_other },
  races: { one: m.driver_need_races_one, other: m.driver_need_races_other },
};

const NO_WEEK: Record<SampleUnit, (amount: Amount) => string> = {
  laps: m.driver_no_week_laps,
  sessions: m.driver_no_week_sessions,
  races: m.driver_no_week_races,
};

const GAPS: Record<SampleUnit, (amount: Amount) => string> = {
  laps: m.driver_week_gap_laps,
  sessions: m.driver_week_gap_sessions,
  races: m.driver_week_gap_races,
};

/** Why a trait has no score, and what the driver can do about it. */
export function missingScoreText(trait: DriverTrait, gameName: string): string {
  if (trait.unavailableReason === "unsupported-by-game") return trait.id === "racecraft" ? m.driver_not_sent_grid({ gameName }) : m.driver_not_sent({ gameName });
  if (trait.unavailableReason === "not-analysed") return m.driver_analyse_to_see();
  const needed = trait.samplesNeeded ?? trait.minimum.score;
  const { one, other } = NEEDED[trait.sampleUnit];
  return needed === 1 ? one() : other({ count: formatNumber(needed) });
}

export function emptyWeeksText(trait: DriverTrait, gameName: string): string {
  if (trait.current.score === null) return missingScoreText(trait, gameName);
  return NO_WEEK[trait.sampleUnit]({ count: formatNumber(trait.minimum.week) });
}

export function weekGapText({ sampleUnit, minimum }: DriverTrait): string {
  return GAPS[sampleUnit]({ count: formatNumber(minimum.week) });
}

export function weeksSummary({ weeks }: DriverTrait): string {
  const scored = weeks.filter((week) => week.score !== null);
  const latest = scored.at(-1);
  if (latest?.score == null) return "";
  const last = { date: formatDate(latest.from), score: formatNumber(latest.score) };
  return scored.length === 1 ? m.driver_score_chart_summary_one(last) : m.driver_score_chart_summary_other({ count: formatNumber(scored.length), ...last });
}
