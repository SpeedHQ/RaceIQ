import { useRaceStrategyHost } from "./host";
import type { PlanOverview } from "./plan-overview";

const EM_DASH = "—";

function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return <div className="min-w-0 rounded border border-app-border bg-app-surface-alt px-3 py-2">
    <dt className="text-app-compact text-app-text-muted">{label}</dt>
    <dd className="mt-0.5 break-words text-app-subtext font-semibold tabular-nums">{value}{detail && <span className="block text-app-compact font-normal text-app-text-muted">{detail}</span>}</dd>
  </div>;
}

export function PlanSummary({ overview, timed, fuelText }: { overview: PlanOverview; timed: boolean; fuelText(value: number): string }) {
  const { m } = useRaceStrategyHost();
  const { stops, totalLaps, fuelTotal, lowestFuel, worstTire } = overview;
  return <div role="group" aria-label={m.race_plan_summary_label()} data-testid="race-plan-summary">
    <dl className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
      <Stat label={m.race_plan_summary_stops()} value={String(stops)} />
      <Stat label={timed ? m.race_plan_summary_laps_estimated() : m.race_plan_total_laps()} value={totalLaps == null ? EM_DASH : String(totalLaps)} />
      <Stat label={m.race_plan_summary_fuel_total()} value={fuelTotal == null ? EM_DASH : fuelText(fuelTotal)} />
      <Stat label={m.race_plan_summary_fuel_lowest()} value={lowestFuel ? fuelText(lowestFuel.value) : EM_DASH} detail={lowestFuel ? m.race_plan_stint({ ordinal: lowestFuel.stint }) : undefined} />
      <Stat label={m.race_plan_summary_tire_worst()} value={worstTire ? `${worstTire.health.toFixed(1)}%` : EM_DASH} detail={worstTire ? m.race_plan_summary_wheel_stint({ wheel: worstTire.wheel, ordinal: worstTire.stint }) : undefined} />
    </dl>
  </div>;
}
