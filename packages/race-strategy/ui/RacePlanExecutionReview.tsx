import type { ReactNode } from "react";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import type { PitStopRecord, RaceStrategySnapshot } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { compoundLabel } from "@raceiq/client-platform/format/compound-label";
import { m as rawM } from "@raceiq/client-platform/messages";
import { fuelValueText } from "./strategy-format";
import { StrategyEventList } from "./StrategyEventList";
import { useStrategyEvents } from "./useStrategyEvents";
import { AutoPlanBadge } from "./AutoPlanBadge";
import { liveMessages, offPlanReasonText, pitEntryKindText, tyreChangeText, verdictText } from "./live-messages";

const WHEELS = ["FL", "FR", "RL", "RR"] as const;

function deltaText(delta: number): string {
  if (delta === 0) return "0";
  return delta > 0 ? `+${delta}` : String(delta);
}

function serviceText(stop: PitStopRecord, plan: RacePlan | null, m: ReturnType<typeof liveMessages>): string {
  const parts: string[] = [];
  if (stop.service.fuelAdded != null) {
    const value = plan ? fuelValueText(stop.service.fuelAdded, plan.fuelUnit, m) : String(stop.service.fuelAdded);
    parts.push(m.race_plan_review_service_fuel({ value }));
  }
  if (stop.service.energyAdded != null) parts.push(m.race_plan_review_service_energy({ value: (stop.service.energyAdded * 100).toFixed(0) }));
  const changed = WHEELS.filter((_, index) => stop.service.tyresChanged[index] === true);
  if (changed.length > 0) parts.push(m.race_plan_review_service_tyres({ wheels: changed.join(", ") }));
  return parts.length > 0 ? parts.join(" · ") : m.race_plan_review_service_none();
}

export function RacePlanExecutionReview({ snapshot, plan, showAutoBadge = true }: { snapshot: RaceStrategySnapshot; plan?: RacePlan | null; showAutoBadge?: boolean }) {
  const m = liveMessages(rawM);
  const events = useStrategyEvents(snapshot.sessionId);
  const stops = snapshot.pitStops;
  const entries = snapshot.pitLaneEntries;
  const replacement = snapshot.execution?.replacement ?? null;
  if (stops.length === 0 && entries.length === 0 && !replacement && events.length === 0) return null;
  const resolvedPlan = plan ?? snapshot.plan;
  const projection = resolvedPlan?.projection;
  const seconds = (value: number | null, testId: string) => <td data-testid={testId} className="pr-2 tabular-nums">{value == null ? m.race_plan_review_not_measured() : m.race_plan_review_seconds({ seconds: value.toFixed(1) })}</td>;
  return <div data-testid="session-plan-review" className="min-w-0 space-y-3">
    {showAutoBadge && resolvedPlan?.origin === "auto" && <AutoPlanBadge />}
    {projection && (projection.confidence === "low" || projection.basis === "fewest-stops") && <div data-testid="session-plan-confidence" className="flex flex-wrap gap-1">
      {projection.basis === "fewest-stops" && <span className="rounded border border-app-border px-1.5 py-0.5 text-xs text-status-warning">{m.race_plan_option_pace_not_learned()}</span>}
      {projection.confidence === "low" && <span className="rounded border border-app-border px-1.5 py-0.5 text-xs text-status-warning">{m.race_plan_option_few_laps()}</span>}
    </div>}
    {replacement && <p data-testid="session-plan-replacement" className="rounded-lg border border-app-border p-2 text-xs text-app-text-secondary">
      {m.race_plan_review_replacement({ lap: replacement.lap, reason: offPlanReasonText(replacement.reason, m) })}
    </p>}
    {stops.length > 0 && <div className="min-w-0 overflow-x-auto">
      <h3 className="mb-1 text-xs font-semibold text-app-text">{m.race_plan_review_title()}</h3>
      <table data-testid="session-plan-stops" className="w-full min-w-[40rem] text-left text-xs">
        <thead><tr className="text-app-text-muted">
          <th className="pr-2 font-medium">{m.race_plan_review_column_stop()}</th>
          <th className="pr-2 font-medium">{m.race_plan_review_planned_lap()}</th>
          <th className="pr-2 font-medium">{m.race_plan_review_actual_lap()}</th>
          <th className="pr-2 font-medium">{m.race_plan_review_lap_delta()}</th>
          <th className="pr-2 font-medium">{m.race_plan_review_service()}</th>
          <th className="pr-2 font-medium">{m.race_plan_review_in_lap_loss()}</th>
          <th className="pr-2 font-medium">{m.race_plan_review_out_lap_loss()}</th>
          <th className="pr-2 font-medium">{m.race_plan_review_stationary()}</th>
          <th className="font-medium">{m.race_plan_review_total_loss()}</th>
        </tr></thead>
        <tbody>
          {stops.map((stop) => <FragmentRow key={stop.ordinal} stop={stop} m={m} plan={resolvedPlan} seconds={seconds} />)}
        </tbody>
      </table>
    </div>}
    {stops.length === 0 && <p role="status" className="text-xs text-app-text-muted">{m.race_plan_review_no_stops()}</p>}
    {entries.length > 0 && <div data-testid="session-plan-pit-entries" className="min-w-0 space-y-1">
      <h3 className="text-xs font-semibold text-app-text">{m.race_plan_live_pit_entries()}</h3>
      <ul className="space-y-1 text-xs">
        {entries.map((entry, index) => <li key={`${entry.lap}-${entry.kind}-${index}`} data-testid="session-pit-entry" data-kind={entry.kind} className="flex flex-wrap gap-x-2 text-app-text-secondary">
          <span className="font-medium text-app-text">{pitEntryKindText(entry.kind, m)}</span>
          <span>{m.race_plan_live_pit_lap({ lap: entry.lap })}</span>
          <span>{m.race_plan_live_pit_stationary({ seconds: entry.stationarySeconds.toFixed(1) })}</span>
          <span>{entry.lossSeconds == null ? m.race_plan_live_pit_lost_unknown() : m.race_plan_live_pit_lost({ seconds: entry.lossSeconds.toFixed(1) })}</span>
          {entry.penaltySeconds != null && <span data-testid="session-pit-entry-penalty">{m.race_plan_live_pit_penalty({ seconds: entry.penaltySeconds.toFixed(1) })}</span>}
        </li>)}
      </ul>
    </div>}
    <StrategyEventList sessionId={snapshot.sessionId} testId="session-strategy-events" itemTestId="session-strategy-event" />
  </div>;
}

function FragmentRow({ stop, m, plan, seconds }: {
  stop: PitStopRecord; m: ReturnType<typeof liveMessages>; plan: RacePlan | null;
  seconds: (value: number | null, testId: string) => ReactNode;
}) {
  const measured = stop.measured;
  return <>
    <tr data-testid={`session-plan-stop-${stop.ordinal}`}>
      <td className="pr-2">{m.race_plan_review_stop_ordinal({ ordinal: stop.ordinal })}</td>
      <td className="pr-2 tabular-nums">{stop.plannedLap ?? "—"}</td>
      <td className="pr-2 tabular-nums">{stop.lap}</td>
      <td data-testid={`session-plan-stop-delta-${stop.ordinal}`} className="pr-2 tabular-nums">{stop.plannedLap == null ? "—" : deltaText(stop.lap - stop.plannedLap)}</td>
      <td className="pr-2">{serviceText(stop, plan, m)}</td>
      {seconds(measured?.inLapLossSeconds ?? null, `session-plan-stop-inlap-${stop.ordinal}`)}
      {seconds(measured?.outLapLossSeconds ?? null, `session-plan-stop-outlap-${stop.ordinal}`)}
      {seconds(measured?.stationarySeconds ?? null, `session-plan-stop-stationary-${stop.ordinal}`)}
      {seconds(measured?.totalLossSeconds ?? null, `session-plan-stop-total-${stop.ordinal}`)}
    </tr>
    <tr>
      <td colSpan={9} className="pb-2">
        <table data-testid={`session-plan-stop-verdicts-${stop.ordinal}`} className="w-full text-left text-xs">
          <thead><tr className="text-app-text-muted">
            <th className="pr-2 font-medium">{m.race_plan_live_column_wheel()}</th>
            <th className="pr-2 font-medium">{m.race_plan_live_column_tyre_change()}</th>
            <th className="pr-2 font-medium">{m.race_plan_live_column_change_verdict()}</th>
            <th className="pr-2 font-medium">{m.race_plan_live_column_compound()}</th>
            <th className="font-medium">{m.race_plan_live_column_compound_verdict()}</th>
          </tr></thead>
          <tbody>
            {WHEELS.map((wheel, index) => {
              const verdict = stop.tyreVerdict[index] ?? { change: "not-checked", compound: "not-checked" } as const;
              return <tr key={wheel} data-testid={`session-plan-stop-${stop.ordinal}-wheel-${index}`} data-change={verdict.change} data-compound-verdict={verdict.compound}>
                <td className="pr-2">{wheel}</td>
                <td className="pr-2">{tyreChangeText(stop.service.tyresChanged[index] ?? null, m)}</td>
                <td className="pr-2">{verdictText(verdict.change, m)}</td>
                <td className="pr-2">{compoundLabel(stop.fittedCompounds[index] ?? null, m)}</td>
                <td>{verdictText(verdict.compound, m)}</td>
              </tr>;
            })}
          </tbody>
        </table>
      </td>
    </tr>
  </>;
}
