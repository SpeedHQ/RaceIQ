import { useId } from "react";
import { useRaceStrategyHost } from "./host";
import { stintAlerts, stintStatus, type StintStatus } from "./plan-overview";
import type { StintForecast } from "./race-plan-projection";

const statusClass: Record<StintStatus, string> = {
  ok: "border-app-border bg-app-bg text-app-text hover:border-app-accent",
  warning: "border-status-warning/70 bg-status-warning/10 text-app-text hover:bg-status-warning/20",
  danger: "border-status-danger/70 bg-status-danger/10 text-app-text hover:bg-status-danger/20",
};

function focusStint(anchorId: string) {
  const target = document.getElementById(anchorId);
  if (!target) return;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: reduced ? "auto" : "smooth", block: "start" });
  target.focus({ preventScroll: true });
}

export function PlanTimeline({ endLaps, forecasts, anchorId, readOnly = false }: { endLaps: readonly number[]; forecasts: readonly StintForecast[]; anchorId(index: number): string; readOnly?: boolean }) {
  const { m } = useRaceStrategyHost();
  const uid = useId();
  return <div role="group" aria-label={m.race_plan_timeline_label()} data-testid="race-plan-timeline" className="min-w-0 overflow-x-auto pb-1">
    <ol className="flex w-full items-stretch">
      {endLaps.map((endLap, index) => {
        const startLap = (endLaps[index - 1] ?? 0) + 1;
        const forecast = forecasts[index];
        const status = forecast ? stintStatus(forecast) : "ok";
        const alerts = forecast ? stintAlerts(forecast) : null;
        const cueId = `${uid}-cue-${index}`;
        const cues = [alerts?.lowFuel && m.race_plan_timeline_low_fuel(), (alerts?.tireDead || alerts?.tireCliff) && m.race_plan_timeline_tire_warning()].filter(Boolean).join(" · ");
        return <li key={index} className="flex min-w-0 items-stretch" style={{ flex: `${Math.max(1, endLap - startLap + 1)} 1 0%`, minWidth: "6.5rem" }}>
          {index > 0 && <span className="flex w-8 shrink-0 flex-col items-center justify-center text-app-compact tabular-nums text-app-text-muted" title={m.race_plan_timeline_stop({ lap: startLap - 1 })}>
            <span aria-hidden="true" className="h-3 w-px bg-app-text-muted" />
            <span><span className="sr-only">{m.race_plan_timeline_stop({ lap: startLap - 1 })}</span><span aria-hidden="true">{startLap - 1}</span></span>
          </span>}
          {readOnly
            ? <div className={`flex min-h-11 min-w-0 flex-1 items-center justify-between gap-1 rounded border px-2 py-1 text-left text-app-compact ${statusClass[status]}`} aria-describedby={cues ? cueId : undefined}>
                <span className="min-w-0 break-words">{m.race_plan_timeline_stint({ ordinal: index + 1, start: startLap, end: endLap })}</span>
                {cues && <span aria-hidden="true" className={`shrink-0 font-bold ${status === "danger" ? "text-status-danger" : "text-status-warning"}`}>⚠</span>}
              </div>
            : <button type="button" className={`flex min-h-11 min-w-0 flex-1 items-center justify-between gap-1 rounded border px-2 py-1 text-left text-app-compact focus-visible:outline-2 focus-visible:outline-app-accent ${statusClass[status]}`} aria-describedby={cues ? cueId : undefined} onClick={() => focusStint(anchorId(index))}>
                <span className="min-w-0 break-words">{m.race_plan_timeline_stint({ ordinal: index + 1, start: startLap, end: endLap })}</span>
                {cues && <span aria-hidden="true" className={`shrink-0 font-bold ${status === "danger" ? "text-status-danger" : "text-status-warning"}`}>⚠</span>}
              </button>}
          {cues && <span id={cueId} className="sr-only">{cues}</span>}
        </li>;
      })}
    </ol>
  </div>;
}
