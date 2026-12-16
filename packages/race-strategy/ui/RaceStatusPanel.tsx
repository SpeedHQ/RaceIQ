import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { RaceStrategyMessages } from "../contracts";
import type { RaceStatusState } from "../contracts/race-planner-state";
import { PitEstimateHeader } from "./PitEstimateHeader";
import { PitWindow } from "./PitWindow";
import { adherenceStateClass, adherenceStateText, reasonText, windowText } from "./StrategyAdherence";
import { fuelValueText } from "./strategy-format";

export interface RaceStatusPanelProps {
  pit: LivePitData | null;
  status: RaceStatusState;
  pitBadge: { label: string; color: string } | null;
  m: RaceStrategyMessages;
}

export function RaceStatusPanel({ pit, status, pitBadge, m }: RaceStatusPanelProps) {
  const windowSummary = status.window ? windowText(status.window, m) : null;
  const stops = status.stopsRemaining != null && status.stopsRemaining > 0 ? m.race_adherence_stops({ count: status.stopsRemaining }) : null;
  const reason = status.reason ? reasonText(status.reason, m) : null;
  const refuelText = status.refuel.visible
    ? status.refuel.amount == null || status.refuel.unit == null
      ? m.race_plan_refuel_unavailable()
      : m.race_plan_refuel({ value: fuelValueText(status.refuel.amount, status.refuel.unit, m) })
    : null;
  const windowHeadline = status.window != null && (status.phase === "open" || status.phase === "overdue" || status.phase === "finish");
  const windowTone = status.phase === "overdue" ? "text-status-danger" : status.phase === "finish" ? "text-status-success" : "text-app-text";
  return <section data-testid="pit-countdown-panel" className="flex min-w-0 flex-col">
    <PitEstimateHeader title={status.state != null ? m.race_status() : m.label_pit_window()} pitBadge={pitBadge}>
      {status.state != null && <span data-testid="race-status-state" role="status" className={`shrink-0 text-sm font-semibold ${adherenceStateClass(status.state)}`}>{adherenceStateText(status.state, m)}</span>}
    </PitEstimateHeader>
    <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-3 text-center">
      {windowHeadline && windowSummary && <p data-testid="race-status-window" className={`text-2xl font-semibold leading-tight ${windowTone}`}>{windowSummary}</p>}
      {status.showPitWindow && <PitWindow pit={pit} showCountdown={!windowHeadline} />}
      {!windowHeadline && status.phase === "unknown" && windowSummary && <p data-testid="race-status-window" className="text-sm text-app-text-secondary">{windowSummary}</p>}
      {(stops || refuelText) && <div className="flex flex-wrap items-baseline justify-center gap-x-3 gap-y-1 text-sm text-app-text-secondary">
        {stops && <span className="text-app-text-muted">{stops}</span>}
        {refuelText && <span data-testid="race-status-refuel">{refuelText}</span>}
      </div>}
      {status.provisional && <p className="text-sm text-status-warning">{m.race_adherence_provisional()}</p>}
      {reason && <p className="text-sm text-app-text-muted">{reason}</p>}
    </div>
  </section>;
}
