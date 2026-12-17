import { useRaceStrategyHost } from "./host";
import type { PlanOverview } from "./plan-overview";
import { plannerMessages } from "./planner-messages";
import { AutoPlanBadge } from "./AutoPlanBadge";

const EM_DASH = "—";

function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="min-w-0 border-l-2 border-app-border pl-3">
    <dt className="text-app-detail text-app-text-muted">{label}</dt>
    <dd className="mt-0.5 break-words text-xl font-semibold tabular-nums text-app-text">{value}{detail && <span className="mt-0.5 block text-app-detail font-normal text-app-text-muted">{detail}</span>}</dd>
  </div>;
}

export function PitTimeTotal({ pitSeconds, source }: { pitSeconds: number; source: "measured" | "settings" }) {
  const { m } = useRaceStrategyHost();
  const pm = plannerMessages(m);
  return <span data-testid="plan-pit-time" className="tabular-nums text-app-detail text-app-text-muted">
    {pm.race_plan_pit_total({ time: `${pitSeconds.toFixed(3)} s` })} · {source === "measured" ? pm.race_plan_pit_time_measured() : pm.race_plan_pit_time_settings()}
  </span>;
}

export function PlanSummary({ overview, timed, fuelText, auto = false }: { overview: PlanOverview; timed: boolean; fuelText(value: number): string; auto?: boolean }) {
  const { m } = useRaceStrategyHost();
  const { stops, totalLaps, fuelTotal, lowestFuel, worstTire } = overview;
  return <div role="group" aria-label={m.race_plan_summary_label()} data-testid="race-plan-summary">
    {auto && <div className="mb-2"><AutoPlanBadge /></div>}
    <dl className="grid min-w-0 grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3 lg:grid-cols-5">
      <Stat label={m.race_plan_summary_stops()} value={String(stops)} />
      <Stat label={timed ? m.race_plan_summary_laps_estimated() : m.race_plan_total_laps()} value={totalLaps == null ? EM_DASH : String(totalLaps)} />
      <Stat label={m.race_plan_summary_fuel_total()} value={fuelTotal == null ? EM_DASH : fuelText(fuelTotal)} />
      <Stat label={m.race_plan_summary_fuel_lowest()} value={lowestFuel ? fuelText(lowestFuel.value) : EM_DASH} detail={lowestFuel ? m.race_plan_stint({ ordinal: lowestFuel.stint }) : undefined} />
      <Stat label={m.race_plan_summary_tire_worst()} value={worstTire ? `${worstTire.health.toFixed(1)}%` : EM_DASH} detail={worstTire ? m.race_plan_summary_wheel_stint({ wheel: worstTire.wheel, ordinal: worstTire.stint }) : undefined} />
    </dl>
  </div>;
}
