import type { ReactNode } from "react";
import { m } from "@raceiq/client-platform/messages";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import { upcomingStopLaps, type RacePlanExecution, type RaceStrategySnapshot } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { RaceStatusState } from "@raceiq/race-strategy-core/contracts/race-planner-state";
import { PitEstimateHeader } from "./PitEstimateHeader";
import { PitWindow } from "./PitWindow";
import { RaceFinishSummary } from "./RaceFinishSummary";
import type { RacePlannerFuelUnit } from "@raceiq/race-strategy-core/contracts/race-planner-state";
import { adherenceStateClass, adherenceStateText, reasonText, windowText } from "./StrategyAdherence";
import { fuelValueText } from "./strategy-format";
import { executionStateText, liveMessages, offPlanReasonText } from "./live-messages";

export interface RaceStatusPanelProps {
  pit: LivePitData | null;
  status: RaceStatusState;
  pitBadge: { label: string; color: string } | null;
  m: RaceStrategyMessages;
  execution?: RacePlanExecution | null;
  plan?: RacePlan | null;
  limits?: RaceStrategySnapshot["limits"] | null;
  replacementAction?: ReactNode;
  fuelUnit?: RacePlannerFuelUnit;
}

/** Stint, next stop and warnings of the plan being driven. */
export function ExecutionStatus({ execution, plan, limits, replacementAction }: Required<Pick<RaceStatusPanelProps, "limits">> & Pick<RaceStatusPanelProps, "replacementAction"> & { execution: RacePlanExecution; plan: RacePlan }) {
  const lm = liveMessages(m);
  const currentStintIndex = Math.min(Math.max(execution.currentPlanStintIndex, 0), Math.max(plan.stints.length - 1, 0));
  const nextStopLap = upcomingStopLaps(execution)?.[0] ?? null;
  const stopsMade = limits?.stopsMade ?? execution.stops.length;
  return <div data-testid="race-status-execution" className="w-full space-y-1 border-t border-app-border pt-2 text-base">
    <div className="flex flex-wrap items-baseline justify-center gap-x-3 gap-y-1 text-app-text-secondary">
      <span data-testid="race-status-stint">{lm.race_plan_live_stint({ ordinal: currentStintIndex + 1, total: plan.stints.length })}</span>
      <span data-testid="race-status-next-stop" data-next-stop-lap={nextStopLap == null ? "" : nextStopLap}>{nextStopLap == null ? lm.race_plan_live_no_more_stops() : lm.race_plan_live_next_stop({ lap: nextStopLap })}</span>
      <span data-testid="race-status-stops">{limits?.maxPitStops != null ? lm.race_plan_live_stops_with_limit({ count: stopsMade, max: limits.maxPitStops }) : lm.race_plan_live_stops({ count: stopsMade })}</span>
    </div>
    {execution.boxSuggestion && <p data-testid="race-status-box-suggestion" className="font-semibold text-status-warning">{lm.race_plan_live_box_suggestion({ lap: execution.boxSuggestion.lap, gain: execution.boxSuggestion.gainSeconds.toFixed(1) })}</p>}
    {!execution.activeFeasible && <p role="alert" data-testid="race-status-infeasible" className="text-status-danger">{lm.race_plan_live_infeasible()}</p>}
    {execution.stopLimitExceeded && <p role="alert" data-testid="race-status-stop-limit" className="text-status-danger">{limits?.maxPitStops != null ? lm.race_plan_live_stop_limit({ max: limits.maxPitStops }) : lm.race_plan_live_stop_limit_unknown()}</p>}
    {execution.replacement && <div data-testid="race-status-replacement" className="space-y-1 rounded-lg border border-app-border p-2 text-sm text-app-text-secondary">
      <p>{lm.race_plan_live_replacement({ lap: execution.replacement.lap, reason: offPlanReasonText(execution.replacement.reason, lm) })}</p>
      {replacementAction}
    </div>}
  </div>;
}

export function RaceStatusPanel({ pit, status, pitBadge, m, execution = null, plan = null, limits = null, replacementAction, fuelUnit = "L" }: RaceStatusPanelProps) {
  const lm = liveMessages(m);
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
      {execution && plan && <span data-testid="race-status-execution-state" className="shrink-0 text-xs font-semibold text-app-text-secondary">{executionStateText(execution.active, lm)}</span>}
      {status.state != null && <span data-testid="race-status-state" role="status" className={`shrink-0 text-sm font-semibold ${adherenceStateClass(status.state)}`}>{adherenceStateText(status.state, m)}</span>}
    </PitEstimateHeader>
    <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-3 text-center">
      {windowHeadline && windowSummary && <p data-testid="race-status-window" className={`text-3xl font-semibold leading-tight ${windowTone}`}>{windowSummary}</p>}
      {status.showPitWindow && pit?.pitRequired !== false && <PitWindow pit={pit} showCountdown={!windowHeadline} />}
      <RaceFinishSummary pit={pit} fuelUnit={fuelUnit} m={m} />
      {!windowHeadline && status.phase === "unknown" && windowSummary && <p data-testid="race-status-window" className="text-base text-app-text-secondary">{windowSummary}</p>}
      {(stops || refuelText) && <div className="flex flex-wrap items-baseline justify-center gap-x-3 gap-y-1 text-base text-app-text-secondary">
        {stops && <span className="text-app-text-muted">{stops}</span>}
        {refuelText && <span data-testid="race-status-refuel">{refuelText}</span>}
      </div>}
      {execution && plan && <ExecutionStatus execution={execution} plan={plan} limits={limits} replacementAction={replacementAction} />}
      {status.provisional && <p className="text-base text-status-warning">{m.race_adherence_provisional()}</p>}
      {reason && <p className="text-base text-app-text-muted">{reason}</p>}
    </div>
  </section>;
}
