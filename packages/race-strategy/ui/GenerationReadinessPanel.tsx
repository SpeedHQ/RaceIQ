import type { GameId } from "@raceiq/shared/games/ids";
import type { RacePlanGenerationMissing, RacePlanGenerationReadiness } from "@raceiq/race-strategy-core/contracts/race-plan";
import { useRaceStrategyHost } from "./host";
import { useStrategyFormat } from "./strategy-format";

type Check = { key: RacePlanGenerationMissing; label: string; count: number | null; required: boolean };

export function GenerationReadinessPanel({ gameId, readiness, ready }: { gameId: GameId; readiness: RacePlanGenerationReadiness; ready: boolean }) {
  const { m } = useRaceStrategyHost();
  const { strategyReasonText } = useStrategyFormat();
  const missing = new Set(readiness.missing);
  const checks: Check[] = [
    { key: "laps", label: m.race_plan_ready_laps(), count: readiness.completedLaps, required: true },
    { key: "fuel", label: m.race_plan_ready_fuel(), count: readiness.fuelLaps, required: true },
    { key: "tires", label: m.race_plan_ready_tires(), count: readiness.tireLaps, required: true },
    ...(gameId === "lmu" ? [{ key: "energy" as const, label: m.race_plan_ready_energy(), count: null, required: true }] : []),
    { key: "pace", label: m.race_plan_ready_pace(), count: readiness.paceLaps, required: false },
  ];
  const hints: Record<RacePlanGenerationMissing, () => string> = {
    laps: m.race_plan_ready_missing_laps,
    fuel: m.race_plan_ready_missing_fuel,
    tires: m.race_plan_ready_missing_tires,
    energy: m.race_plan_ready_missing_energy,
    pace: m.race_plan_ready_missing_pace,
    weather: m.race_plan_ready_missing_weather,
    compound: m.race_plan_ready_missing_compound,
    pi: m.race_plan_ready_missing_pi,
  };
  const contextual = (["weather", "compound", "pi"] as const).filter((key) => missing.has(key));
  const excluded = readiness.exclusions.filter((item) => item.count > 0);
  return <section data-testid="generation-readiness" data-ready={ready} aria-label={m.race_plan_ready_title()}
    className={`space-y-3 rounded-xl border p-3 text-app-detail ${ready ? "border-app-border bg-app-surface/40" : "border-status-warning/50 bg-status-warning/5"}`}>
    <p role="status" className={`font-semibold ${ready ? "text-app-text" : "text-status-warning"}`}>{ready ? m.race_plan_ready_ok() : m.race_plan_ready_blocked()}</p>
    <ul className="space-y-1.5">
      {checks.map((check) => {
        const ok = !missing.has(check.key);
        return <li key={check.key} data-testid={`readiness-${check.key}`} data-ok={ok} className="flex min-w-0 gap-2">
          <span aria-hidden="true" className={`mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${ok ? "bg-status-success/20 text-status-success" : check.required ? "bg-status-warning/20 text-status-warning" : "bg-app-border text-app-text-muted"}`}>{ok ? "✓" : "!"}</span>
          <span className="min-w-0">
            <span className="text-app-text">{check.label}</span>
            {check.count != null && <span className="text-app-text-muted"> · {m.race_plan_ready_count({ count: check.count })}</span>}
            {!ok && <span className="block text-app-text-muted">{hints[check.key]()}</span>}
          </span>
        </li>;
      })}
    </ul>
    {contextual.map((key) => <p key={key} className="text-app-text-muted">{hints[key]()}</p>)}
    <p className="text-app-text-muted">
      {m.race_plan_ready_sessions({ count: readiness.sessionsConsidered })}
      {readiness.liveStintIncluded && <> · {m.race_plan_ready_live_included()}</>}
    </p>
    {excluded.length > 0 && <p className="text-app-text-muted">{m.race_plan_ready_excluded({ reasons: excluded.map((item) => `${strategyReasonText(item.reason)} (${item.count})`).join(", ") })}</p>}
  </section>;
}
