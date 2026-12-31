import * as m from "@raceiq/client-platform/messages";
import type { DriverFindingCount, DriverTraitFinding } from "@raceiq/shared/racing/driver-profile/overview";
import { FINDING_ADVICE } from "./finding-advice";
import { formatNumber, type Tone } from "./format";

type CountFinding = Extract<DriverTraitFinding, { kind: "count" }>;

const COUNTED_BELOW = 10;
const SPREAD_TARGET = 0.9;
/** As many as most exercises ask for. */
const CLEAN_RUN = 5;

const UNIT_RATES: Record<CountFinding["unit"], (count: { affected: string; total: string }) => string> = {
  laps: m.driver_fault_laps,
  "braking-zones": m.driver_rate_braking_zones,
  races: m.driver_rate_races,
};

const share = ({ affected, checked }: DriverFindingCount) => (affected / checked) * 100;

/** Out of 100, or the plain count when there are few or when it would round to none. */
function shownCount(count: DriverFindingCount): { affected: number; total: number } {
  const rounded = Math.round(share(count));
  const plain = count.checked < COUNTED_BELOW || (count.affected > 0 && rounded === 0);
  return plain ? { affected: count.affected, total: count.checked } : { affected: rounded, total: 100 };
}

function countText(count: DriverFindingCount, unit: CountFinding["unit"]): string {
  const { affected, total } = shownCount(count);
  return UNIT_RATES[unit]({ affected: formatNumber(affected), total: formatNumber(total) });
}

export function rateText(finding: DriverTraitFinding): string {
  return finding.kind === "spread" ? m.driver_rate_spread({ seconds: formatNumber(finding.currentS, 2) }) : countText(finding.current, finding.unit);
}

export function findingLine(finding: DriverTraitFinding): string {
  return m.driver_finding_line({ finding: FINDING_ADVICE[finding.id].name(), rate: rateText(finding) });
}

/** Now against the previous period; null when the server has nothing to compare with. */
export function rateChange(finding: DriverTraitFinding): { text: string; tone: Tone } | null {
  let before: string;
  let isSame: boolean;
  let isLess: boolean;
  if (finding.kind === "spread") {
    if (finding.previousS === null) return null;
    before = m.driver_seconds({ seconds: formatNumber(finding.previousS, 2) });
    isSame = before === m.driver_seconds({ seconds: formatNumber(finding.currentS, 2) });
    isLess = finding.currentS < finding.previousS;
  } else {
    if (finding.previous === null) return null;
    before = countText(finding.previous, finding.unit);
    isSame = before === rateText(finding);
    isLess = share(finding.current) < share(finding.previous);
  }
  if (isSame) return { text: m.driver_rate_same(), tone: "neutral" };
  const text = isLess ? m.driver_rate_down({ rate: before }) : m.driver_rate_up({ rate: before });
  if (!finding.judged) return { text, tone: "neutral" };
  return { text, tone: isLess ? "good" : "bad" };
}

export function stintText({ early, later }: NonNullable<CountFinding["stint"]>): string {
  return m.driver_stint({ early: formatNumber(share(early)), later: formatNumber(share(later)) });
}

export function goalText(finding: DriverTraitFinding): string {
  return FINDING_ADVICE[finding.id].goal({ seconds: finding.kind === "spread" ? formatNumber(finding.currentS * SPREAD_TARGET, 2) : "" });
}

function cleanRunText(unit: CountFinding["unit"], score: string | null): string {
  const count = formatNumber(CLEAN_RUN);
  if (unit === "races") return score === null ? m.driver_worked_none_races({ count }) : m.driver_worked_none_races_score({ count, score });
  return score === null ? m.driver_worked_none_laps({ count }) : m.driver_worked_none_laps_score({ count, score });
}

export function workedText(finding: DriverTraitFinding, score: number | null): string {
  if (!finding.judged) return m.driver_worked_trail_braking();
  const target = score === null || score === 100 ? null : formatNumber(score);
  if (finding.kind === "spread") {
    const seconds = formatNumber(finding.currentS, 2);
    return target === null ? m.driver_worked_spread({ seconds }) : m.driver_worked_spread_score({ seconds, score: target });
  }
  const { affected, total } = shownCount(finding.current);
  if (affected <= 1 || affected === total) return cleanRunText(finding.unit, target);
  const rate = rateText(finding);
  return target === null ? m.driver_worked({ rate }) : m.driver_worked_score({ rate, score: target });
}
