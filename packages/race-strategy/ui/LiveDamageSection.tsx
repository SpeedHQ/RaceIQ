import type { DamageState } from "@raceiq/race-strategy-core/contracts/race-time-strategy";
import { useRaceStrategyHost } from "./host";
import { damageAdviceText, liveMessages } from "./live-messages";

const MEASURED_LAPS_REQUIRED = 2;

function sourceText(source: NonNullable<DamageState["repairSource"]>, m: ReturnType<typeof liveMessages>): string {
  if (source === "sim") return m.strategy_damage_source_sim();
  if (source === "measured") return m.strategy_damage_source_measured();
  return m.strategy_damage_source_settings();
}

export function LiveDamageSection({ damage }: { damage: DamageState | null }) {
  const { m: rawM } = useRaceStrategyHost();
  const m = liveMessages(rawM);
  if (!damage || (!damage.damaged && damage.status === "none")) return null;
  const seconds = (value: number) => m.race_plan_review_seconds({ seconds: value.toFixed(1) });
  const measured = damage.status === "measured" && damage.costSecondsPerLap != null;
  return <div data-testid="live-plan-damage" data-status={damage.status} className="min-w-0 space-y-1 rounded-lg border border-app-border p-2 text-xs text-app-text-secondary">
    <p className="font-semibold text-app-text">{m.strategy_damage_title()}</p>
    {measured
      ? <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt>{m.strategy_damage_cost_per_lap()}</dt>
        <dd data-testid="live-plan-damage-cost" className="tabular-nums text-app-text">{seconds(damage.costSecondsPerLap ?? 0)}</dd>
        {damage.costToFlagSeconds != null && <>
          <dt>{m.strategy_damage_cost_to_flag()}</dt>
          <dd data-testid="live-plan-damage-flag" className="tabular-nums text-app-text">{seconds(damage.costToFlagSeconds)}</dd>
        </>}
        <dt>{m.strategy_damage_repair_time()}</dt>
        <dd data-testid="live-plan-damage-repair" className="text-app-text">
          {damage.repairSeconds == null || damage.repairSource == null
            ? m.strategy_damage_repair_unknown()
            : <>{seconds(damage.repairSeconds)} · <span data-testid="live-plan-damage-source" data-source={damage.repairSource}>{sourceText(damage.repairSource, m)}</span></>}
        </dd>
      </dl>
      : <p data-testid="live-plan-damage-measuring">{m.strategy_damage_measuring({ count: Math.min(damage.lapsMeasured, MEASURED_LAPS_REQUIRED), required: MEASURED_LAPS_REQUIRED })}</p>}
    {measured && damage.advice && <p data-testid="live-plan-damage-advice" data-advice={damage.advice} className="font-semibold text-app-text">{damageAdviceText(damage.advice, m)}</p>}
  </div>;
}
