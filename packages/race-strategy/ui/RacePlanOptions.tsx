import type { RankedPlan } from "../contracts/race-time-strategy";
import { useRaceStrategyHost } from "./host";
import { PitTimeTotal } from "./PlanSummary";
import { plannerMessages, conditionLabel } from "./planner-messages";
import { compoundLabel } from "./strategy-format";

const COMPOUND_COLORS: Readonly<Record<string, string>> = {
  soft: "var(--brand-f1-compound-soft)",
  medium: "var(--brand-f1-compound-medium)",
  hard: "var(--brand-f1-compound-hard)",
  inter: "var(--brand-f1-compound-inter)",
  intermediate: "var(--brand-f1-compound-inter)",
  wet: "var(--brand-f1-compound-wet)",
  wet_compound: "var(--brand-f1-compound-wet)",
};

function compoundColor(compound: string | null, gameId: string) {
  const key = (compound ?? "").trim().toLowerCase();
  if (COMPOUND_COLORS[key]) return COMPOUND_COLORS[key]!;
  if (key.includes("wet") || key.includes("rain")) return "var(--brand-f1-compound-wet)";
  if (key.includes("inter")) return "var(--brand-f1-compound-inter)";
  if (gameId === "acc" || gameId === "ac-evo" || gameId === "fm-2023") return "var(--brand-f1-compound-medium)";
  return "var(--brand-f1-compound-medium)";
}

function pad2(value: number) { return String(value).padStart(2, "0"); }

export function formatRaceTime(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  return `${hours}:${pad2(minutes)}:${pad2(whole % 60)}`;
}

export function formatDelta(seconds: number): string {
  if (!Number.isFinite(seconds) || Math.abs(seconds) < 0.0005) return "0.000 s";
  return `${seconds > 0 ? "+" : "-"}${Math.abs(seconds).toFixed(3)} s`;
}

function OptionTimeline({ plan, gameId, totalLaps }: { plan: RankedPlan; gameId: string; totalLaps: number }) {
  const { m } = useRaceStrategyHost();
  const pm = plannerMessages(m);
  const stints = plan.stints;
  let previousEnd = 0;
  const segments = stints.map((stint, index) => {
    const length = Math.max(1, stint.endLap - previousEnd);
    const startLap = previousEnd + 1;
    previousEnd = stint.endLap;
    return { stint, index, length, startLap };
  });
  return <div data-testid="option-stint-bar" className="min-w-0 space-y-1">
    <div role="group" aria-label={pm.race_plan_timeline_aria({ label: plan.label })} className="relative h-8 w-full overflow-hidden rounded border border-app-border bg-app-surface">
      <div className="flex h-full w-full">
        {segments.map(({ stint, index, length, startLap }) => <div key={index} title={`${compoundLabel(stint.compounds[0] ?? null, m)} · L${startLap}–${stint.endLap}`} style={{ flexGrow: length, flexBasis: 0, backgroundColor: compoundColor(stint.compounds[0] ?? null, gameId) }} className="flex min-w-0 items-center justify-center border-r border-app-bg/40 text-[10px] font-semibold text-white last:border-r-0">
          <span className="truncate px-0.5">{compoundLabel(stint.compounds[0] ?? null, m).slice(0, 1)}</span>
        </div>)}
      </div>
      {stints.slice(0, -1).map((stint, index) => {
        const window = plan.stopWindows[index];
        if (!window) return null;
        const left = Math.max(0, Math.min(100, (window.earliest / Math.max(1, totalLaps)) * 100));
        const width = Math.max(1.5, ((Math.max(window.earliest, window.latest) - window.earliest) / Math.max(1, totalLaps)) * 100);
        const stopLeft = Math.max(0, Math.min(100, (stint.endLap / Math.max(1, totalLaps)) * 100));
        return <div key={index}>
          <div aria-hidden="true" className="absolute top-0 h-full bg-status-warning/35 outline outline-1 outline-status-warning/70" style={{ left: `${left}%`, width: `${width}%` }} />
          <div aria-hidden="true" className="absolute top-0 h-full w-0.5 bg-app-text" style={{ left: `${stopLeft}%` }} />
        </div>;
      })}
    </div>
    <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-app-compact text-app-text-muted">
      {stints.map((stint, index) => <span key={index}>{index > 0 ? "→ " : ""}{compoundLabel(stint.compounds[0] ?? null, m)}</span>)}
      {stints.slice(0, -1).map((stint, index) => plan.stopWindows[index] ? <span key={`window-${index}`} className="tabular-nums">
        {pm.race_plan_option_stop_lap({ lap: stint.endLap })} · {pm.race_plan_option_window({ earliest: plan.stopWindows[index]!.earliest, latest: plan.stopWindows[index]!.latest })}
      </span> : null)}
    </div>
  </div>;
}

function OptionBadges({ plan }: { plan: RankedPlan }) {
  const { m } = useRaceStrategyHost();
  const pm = plannerMessages(m);
  const badges: { key: string; label: string; tone: string }[] = [];
  if (plan.tags.includes("recommended")) badges.push({ key: "recommended", label: pm.race_plan_option_recommended(), tone: "border-app-accent text-app-accent" });
  if (plan.tags.includes("fastest")) badges.push({ key: "fastest", label: pm.race_plan_option_fastest(), tone: "border-status-warning text-status-warning" });
  if (plan.tags.includes("fewest-stops")) badges.push({ key: "fewest-stops", label: pm.race_plan_option_fewest_stops(), tone: "border-app-border text-app-text-muted" });
  if (plan.projection.basis === "fewest-stops") badges.push({ key: "not-learned", label: pm.race_plan_option_pace_not_learned(), tone: "border-status-warning text-status-warning" });
  else if (plan.projection.confidence === "low") badges.push({ key: "few-laps", label: pm.race_plan_option_few_laps(), tone: "border-status-warning text-status-warning" });
  return <ul className="flex flex-wrap gap-1" aria-label={pm.race_plan_options_title()}>
    {badges.map((badge) => <li key={badge.key} className={`rounded-full border px-2 py-0.5 text-app-compact ${badge.tone}`}>{badge.label}</li>)}
  </ul>;
}

export function RacePlanOptionRow({ plan, selected, onSelect, gameId, timed, pitTimeSource, single }: {
  plan: RankedPlan; selected: boolean; onSelect(): void; gameId: string; timed: boolean; pitTimeSource: "measured" | "settings"; single: boolean;
}) {
  const { m, Button } = useRaceStrategyHost();
  const pm = plannerMessages(m);
  const { projection, deltaSeconds } = plan;
  const raceSeconds = projection.raceSeconds;
  const drivingSeconds = raceSeconds == null ? null : Math.max(0, raceSeconds - projection.pitSeconds);
  const totalLaps = plan.stints.at(-1)?.endLap ?? 1;
  return <li className={`min-w-0 rounded-xl border p-3 ${selected ? "border-app-accent bg-app-surface" : "border-app-border bg-app-bg"}`} data-testid="race-plan-option" data-selected={selected || undefined}>
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <Button variant={selected ? "app-primary" : "app-outline"} type="button" aria-pressed={selected} aria-label={pm.race_plan_option_select({ label: plan.label })} className="h-auto max-w-full min-w-0 whitespace-normal text-left" onClick={onSelect}>
          <span className="break-words">{plan.label}</span>
        </Button>
        <OptionBadges plan={plan} />
      </div>
      <div className="min-w-0 space-y-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          {timed && <span data-testid="option-laps" className="text-app-detail tabular-nums text-app-text-muted">{pm.race_plan_option_laps({ count: projection.laps })}</span>}
          {raceSeconds == null
            ? <strong data-testid="option-race-time" className="text-app-subtext font-semibold text-app-text-muted">{pm.race_plan_option_not_estimated()}</strong>
            : <>
              <strong data-testid="option-race-time" className="text-app-title font-semibold tabular-nums text-app-text">{formatRaceTime(raceSeconds)}</strong>
              <span data-testid="option-uncertainty" className="text-app-detail tabular-nums text-app-text-muted">{pm.race_plan_option_uncertainty({ seconds: formatDelta(projection.marginSeconds).replace(" s", "").replace("+", "") })}</span>
            </>}
          {!single && raceSeconds != null && <span data-testid="option-delta" className="text-app-detail tabular-nums text-app-text-muted">{pm.race_plan_option_delta({ seconds: formatDelta(deltaSeconds) })}</span>}
        </div>
        {raceSeconds != null && drivingSeconds != null && <p className="text-app-compact tabular-nums text-app-text-muted">{pm.race_plan_option_driving_time({ time: formatRaceTime(drivingSeconds) })}</p>}
      </div>
      <OptionTimeline plan={plan} gameId={gameId} totalLaps={totalLaps} />
      <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 text-app-detail text-app-text-muted">
        <span data-testid="option-stops" className="tabular-nums">{projection.stops === 1 ? pm.race_plan_option_stop_one() : pm.race_plan_option_stops({ count: projection.stops })}</span>
        <span data-testid="option-confidence" className="tabular-nums">{pm.race_plan_option_confidence({ confidence: projection.confidence === "measured" ? pm.race_plan_pace_confidence_measured() : pm.race_plan_pace_confidence_low() })}</span>
        <PitTimeTotal pitSeconds={projection.pitSeconds} source={pitTimeSource} />
      </div>
      {plan.stints.some((stint, index) => stint.expectedConditions != null || plan.conditionsSource[index] === "forecast") && <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-app-compact text-app-text-muted">
        {plan.stints.map((stint, index) => <span key={index}>{conditionLabel(stint.expectedConditions ?? "unknown", pm)}{plan.conditionsSource[index] === "forecast" ? ` · ${pm.race_plan_conditions_from_forecast()}` : ""}</span>)}
      </p>}
    </div>
  </li>;
}

export function RacePlanOptions({ options, selectedIndex, onSelect, gameId, timed, pitTimeSource, backfillPending }: {
  options: readonly RankedPlan[]; selectedIndex: number; onSelect(index: number): void; gameId: string; timed: boolean;
  pitTimeSource: "measured" | "settings"; backfillPending?: number;
}) {
  const { m } = useRaceStrategyHost();
  const pm = plannerMessages(m);
  if (options.length === 0) return null;
  const single = options.length === 1;
  return <section data-testid="race-plan-options" aria-label={pm.race_plan_options_title()} className="min-w-0 space-y-2 rounded-xl border border-app-border bg-app-bg p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-semibold">{pm.race_plan_options_title()}</h3>
      {backfillPending ? <p role="status" className="text-app-compact text-status-warning">{pm.race_plan_pace_backfill({ pending: backfillPending })}</p> : null}
    </div>
    {single && <p className="text-app-compact text-app-text-muted">{pm.race_plan_option_limited()}</p>}
    <ol className="space-y-2">
      {options.map((plan, index) => <RacePlanOptionRow key={`${plan.label}:${index}`} plan={plan} selected={index === selectedIndex} onSelect={() => onSelect(index)} gameId={gameId} timed={timed} pitTimeSource={pitTimeSource} single={single} />)}
    </ol>
  </section>;
}
