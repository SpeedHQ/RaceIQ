import { Link } from "@tanstack/react-router";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import { useActiveRacePlans } from "./race-plans";
import { RacePlanPicker } from "./RacePlanPicker";
import { useRaceStrategyHost } from "./host";
import type { RacePlan } from "@raceiq/race-strategy-core/contracts/race-plan";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { isRacePlanApplicable, projectRacePlan, racePlanProgress, type StintForecast, type TireForecast } from "./race-plan-projection";
import { compoundLabel } from "./strategy-format";

type PlanStint = RacePlan["stints"][number];

const WHEELS = ["FL", "FR", "RL", "RR"] as const;

function compoundsText(compounds: PlanStint["compounds"], m: RaceStrategyMessages): string {
  return compounds.map((compound, wheel) => `${WHEELS[wheel]} ${compoundLabel(compound, m)}`).join(" · ");
}

function planFuelText(plan: RacePlan, value: number | null, m: RaceStrategyMessages): string {
  if (value == null) return m.strategy_unavailable();
  return plan.fuelUnit === "tankFraction" ? `${(value * 100).toFixed(1)}%` : `${value.toFixed(1)} L`;
}

function CurrentStintDetail({ plan, stint, currentLap, m }: { plan: RacePlan; stint: PlanStint; currentLap: number | null; m: RaceStrategyMessages }) {
  const evidence = stint.evidence;
  return <>
    <p>{m.race_plan_current_stint({ ordinal: plan.stints.indexOf(stint) + 1, endLap: stint.endLap })}</p>
    {stint.endLap === plan.totalLaps ? <p>{m.race_plan_finish_no_stop()}</p> : <p>{m.race_plan_next_stop({ lap: stint.endLap, remaining: Math.max(0, stint.endLap - currentLap! + 1) })}</p>}
    <p>{m.race_plan_live_fuel({ fuel: planFuelText(plan, stint.startFuel, m), compounds: compoundsText(stint.compounds, m) })}</p>
    {evidence && <Link className="block text-xs text-app-text-muted underline" to="/$gameid/sessions/$sessionId/analyse/debrief" params={{ gameid: getGame(plan.gameId).routePrefix, sessionId: String(evidence.sessionId) }} hash={`stint-${encodeURIComponent(evidence.id)}`}>{m.race_plan_live_source({ session: stint.sourceSessionId ?? evidence.sessionId, stint: evidence.ordinal, laps: evidence.completedLaps })}</Link>}
  </>;
}

function PlanStatus({ plan, applicable, finished, currentStint, currentLap, m }: { plan: RacePlan; applicable: boolean; finished: boolean; currentStint: PlanStint | null; currentLap: number | null; m: RaceStrategyMessages }) {
  if (!applicable) return <p role="status" className="text-status-warning">{m.race_plan_mismatch()}</p>;
  if (finished) return <p role="status" className="text-app-text-muted">{m.race_plan_complete()}</p>;
  if (currentStint == null) return <p role="status" className="text-app-text-muted">{m.race_plan_lap_unavailable()}</p>;
  return <CurrentStintDetail plan={plan} stint={currentStint} currentLap={currentLap} m={m} />;
}

function LivePlanBody({ loading, failed, onRetry, plan, applicable, finished, currentStint, currentLap, m }: {
  loading: boolean; failed: boolean; onRetry(): void; plan: RacePlan | null; applicable: boolean; finished: boolean; currentStint: PlanStint | null; currentLap: number | null; m: RaceStrategyMessages;
}) {
  const { Button } = useRaceStrategyHost();
  if (loading) return <p role="status" className="text-sm text-app-text-muted">{m.common_loading()}</p>;
  if (failed) return <p role="alert" className="text-sm text-status-danger">{m.race_plan_live_error()} <Button variant="app-ghost" size="app-sm" onClick={onRetry}>{m.strategy_retry()}</Button></p>;
  if (!plan) return <p className="text-sm text-app-text-muted">{m.race_plan_none_loaded()}</p>;
  return <div className="min-w-0 break-words text-sm"><p className="font-medium">{plan.name}</p><PlanStatus plan={plan} applicable={applicable} finished={finished} currentStint={currentStint} currentLap={currentLap} m={m} /></div>;
}

export function LiveRaceStrategy({ gameId, carId, trackId, pi, currentLap, onManage }: { gameId: GameId; carId: string | null; trackId: string | null; pi: number | null; currentLap: number | null; onManage?: () => void }) {
  const { m, Button } = useRaceStrategyHost();
  const query = useActiveRacePlans();
  const plan = carId == null || trackId == null ? null : query.data?.plans.find((item) => item.gameId === gameId && item.carId === carId && item.trackId === trackId) ?? null;
  const applicable = isRacePlanApplicable(plan, { gameId, carId, trackId, pi });
  const { currentStint, finished } = plan ? racePlanProgress(plan, currentLap) : { currentStint: null, finished: false };
  const baseline = currentStint?.baseline;
  const body = <LivePlanBody loading={query.isLoading} failed={query.isError} onRetry={() => void query.refetch()} plan={plan} applicable={applicable} finished={finished} currentStint={currentStint} currentLap={currentLap} m={m} />;
  return <section data-testid="live-race-strategy" className="min-w-0 space-y-2 rounded-xl border border-app-border bg-app-surface p-3" aria-labelledby="live-race-strategy-title">
    <div className="flex min-w-0 flex-wrap items-start justify-between gap-2"><div className="min-w-0"><h2 id="live-race-strategy-title" className="text-sm font-semibold">{m.race_plan_live_title()}</h2>{body}</div><div className="flex shrink-0 flex-wrap items-center gap-2"><RacePlanPicker gameId={gameId} carId={carId} trackId={trackId} pi={pi} />{onManage && <Button variant="app-outline" size="app-sm" className="shrink-0" onClick={onManage}>{m.race_plan_manage()}</Button>}</div></div>
    {baseline && <ul aria-label={m.race_plan_sources_label()} className="flex flex-wrap gap-x-3 text-xs text-app-text-muted">
      {baseline.sources.map((source) => <li key={`${source.sessionId}:${source.id}`}><Link className="underline" to="/$gameid/sessions/$sessionId/analyse/debrief" params={{ gameid: getGame(gameId).routePrefix, sessionId: String(source.sessionId) }} hash={`stint-${encodeURIComponent(source.id)}`}>{m.review_session()} {source.sessionId} · {new Date(source.endedAt ?? source.startedAt).toLocaleDateString()}</Link></li>)}
    </ul>}
  </section>;
}

function TireLifeRow({ tire, wheel, compound, m }: { tire: TireForecast; wheel: number; compound: string | null; m: RaceStrategyMessages }) {
  const unavailable = tire.zeroWear || tire.cliffLaps == null || tire.deadLaps == null;
  return <tr data-testid="race-strategy-tire-life" className="border-b border-app-border/50 last:border-0">
    <th scope="row" className="py-1 text-left">{WHEELS[wheel]}</th>
    <td className="py-1">{compoundLabel(compound, m)}</td>
    {unavailable ? <td colSpan={2} className="py-1 text-right text-app-text-muted">{tire.zeroWear ? m.race_plan_tire_no_wear() : m.strategy_unavailable()}</td> : <>
      <td className="py-1 text-right">{tire.cliffLaps!.toFixed(1)}<span className="block text-app-text-dim">{tire.cliffPct}%</span></td>
      <td className="py-1 text-right">{tire.deadLaps!.toFixed(1)}<span className="block text-app-text-dim">{tire.deadPct}%</span></td>
    </>}
  </tr>;
}

function TireLifeTable({ forecast, stint, m }: { forecast: StintForecast; stint: PlanStint; m: RaceStrategyMessages }) {
  return <table className="w-full table-fixed text-xs">
    <caption className="pb-1 text-left text-app-text-muted">{forecast.tiresFresh ? m.race_plan_fresh_tires() : m.race_plan_tires_carried()}</caption>
    <thead className="text-app-text-muted"><tr className="border-b border-app-border">
      <th scope="col" className="w-10 py-1 text-left font-normal">{m.pit_timeline_corner()}</th>
      <th scope="col" className="py-1 text-left font-normal">{m.accsetup_compound()}</th>
      <th scope="col" className="py-1 text-right font-normal">{m.pit_cliff()}<span className="block">{m.pitwindow_laps()}</span></th>
      <th scope="col" className="py-1 text-right font-normal">{m.pit_dead()}<span className="block">{m.pitwindow_laps()}</span></th>
    </tr></thead>
    <tbody className="tabular-nums">{forecast.tires.map((tire, wheel) => <TireLifeRow key={wheel} tire={tire} wheel={wheel} compound={stint.compounds[wheel] ?? null} m={m} />)}</tbody>
  </table>;
}

function TireWarning({ forecast, m }: { forecast: StintForecast; m: RaceStrategyMessages }) {
  const dead = forecast.tires.some((tire) => tire.health != null && tire.health <= tire.deadPct);
  const cliff = forecast.tires.some((tire) => tire.health != null && tire.health <= tire.cliffPct);
  if (!dead && !cliff) return null;
  return <p role="status" className={`text-xs ${dead ? "text-status-danger" : "text-status-warning"}`}>{m.label_tires()}: {dead ? m.race_plan_dead_warning() : m.race_plan_cliff_warning()}</p>;
}

function NextStint({ plan, stint, ordinal, m }: { plan: RacePlan; stint: PlanStint; ordinal: number; m: RaceStrategyMessages }) {
  return <div data-testid="race-strategy-next-stint" className="border-t border-app-border pt-2 text-xs text-app-text-secondary">
    <p className="font-semibold">{m.race_plan_stint({ ordinal })}</p>
    <p>{m.race_plan_live_fuel({ fuel: planFuelText(plan, stint.startFuel, m), compounds: compoundsText(stint.compounds, m) })}</p>
  </div>;
}

function StintForecastView({ plan, index, stint, nextStint, forecast, currentLap, m }: { plan: RacePlan; index: number; stint: PlanStint; nextStint: PlanStint | null | undefined; forecast: StintForecast; currentLap: number | null; m: RaceStrategyMessages }) {
  return <>
    <p className="text-xs text-app-text-muted">{m.race_plan_current_stint({ ordinal: index + 1, endLap: stint.endLap })}</p>
    <p className="font-semibold tabular-nums">{nextStint ? m.race_plan_next_stop({ lap: stint.endLap, remaining: Math.max(0, stint.endLap - currentLap! + 1) }) : m.race_plan_finish_no_stop()}</p>
    <p className="text-xs text-app-text-secondary">{m.race_plan_required_fuel({ value: planFuelText(plan, forecast.consumed, m) })}</p>
    {forecast.fuelWarning && <p role="status" className="text-xs text-status-danger">{m.race_plan_fuel_short()}</p>}
    <TireLifeTable forecast={forecast} stint={stint} m={m} />
    <TireWarning forecast={forecast} m={m} />
    {nextStint && <NextStint plan={plan} stint={nextStint} ordinal={index + 2} m={m} />}
  </>;
}

export function LoadedRacePlanSummary({ plan }: { plan: RacePlan }) {
  const { m } = useRaceStrategyHost();
  const first = plan.stints[0];
  return <section data-testid="live-plan-loaded" aria-label={m.race_plan_live_title()} className="min-w-0 space-y-1 rounded-xl border border-app-border bg-app-surface p-3 text-xs text-app-text-secondary">
    <p className="text-app-compact font-semibold text-app-text-muted">{m.race_plan_live_title()}</p>
    <p className="truncate text-sm font-semibold text-app-text">{plan.name}</p>
    {first && <p>{m.race_plan_live_fuel({ fuel: planFuelText(plan, first.startFuel, m), compounds: compoundsText(first.compounds, m) })}</p>}
  </section>;
}

export function CompactRaceStrategy({ plan, currentLap }: { plan: RacePlan; currentLap: number | null }) {
  const { m, useSettings } = useRaceStrategyHost();
  const { displaySettings } = useSettings();
  const { index, currentStint, nextStint, finished } = racePlanProgress(plan, currentLap);
  const forecast = currentStint ? projectRacePlan(
    plan, (_stint, stintIndex) => plan.stints[stintIndex]?.baseline ?? plan.stints[stintIndex]?.evidence ?? null,
    (compound) => getTireThresholds(displaySettings.tireThresholdOverrides ?? {}, plan.gameId, compound),
  )[index] ?? null : null;
  const unavailable = !currentStint || !forecast;
  return <div data-testid="race-strategy-summary" className="min-w-0 space-y-2 break-words">
    <p className="font-semibold">{plan.name}</p>
    {finished ? <p role="status">{m.race_plan_complete()}</p> : unavailable ? <p role="status">{m.race_plan_lap_unavailable()}</p>
      : <StintForecastView plan={plan} index={index} stint={currentStint} nextStint={nextStint} forecast={forecast} currentLap={currentLap} m={m} />}
  </div>;
}
