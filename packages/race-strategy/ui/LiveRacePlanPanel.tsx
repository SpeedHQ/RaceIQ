import { useState } from "react";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import { RacePlanSchema } from "@raceiq/shared/racing/strategy/race-plan";
import type { RaceStrategySnapshot, TyreVerdict } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { compoundLabel } from "@raceiq/client-platform/format/compound-label";
import { m as rawM } from "@raceiq/client-platform/messages";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { Button } from "@raceiq/client-ui/button";
import { raceStrategyApi } from "./rpc";
import { liveMessages, offPlanReasonText, pitEntryKindText, tyreChangeText, verdictText } from "./live-messages";
import { RaceStrategySnapshotSchema } from "@raceiq/shared/racing/strategy/race-time-strategy";
import { RacePlanPicker } from "./RacePlanPicker";
import { KeepRacePlanError, useKeepRacePlan } from "./race-plans";

const WHEELS = ["FL", "FR", "RL", "RR"] as const;

function ConfidenceBadges({ plan, m }: { plan: RacePlan; m: ReturnType<typeof liveMessages> }) {
  const projection = plan.projection;
  if (!projection || (projection.confidence !== "low" && projection.basis !== "fewest-stops")) return null;
  return <div data-testid="live-plan-confidence" className="flex flex-wrap gap-1">
    {projection.basis === "fewest-stops" && <span className="rounded border border-app-border px-1.5 py-0.5 text-xs text-status-warning">{m.race_plan_option_pace_not_learned()}</span>}
    {projection.confidence === "low" && <span className="rounded border border-app-border px-1.5 py-0.5 text-xs text-status-warning">{m.race_plan_option_few_laps()}</span>}
  </div>;
}

function WheelRows({ verdicts, compounds, changed, m, testPrefix }: {
  verdicts: readonly TyreVerdict[]; compounds: readonly (string | null)[]; changed: readonly (boolean | null)[]; m: ReturnType<typeof liveMessages>; testPrefix: string;
}) {
  return <table className="w-full text-left text-xs">
    <thead><tr>
      <th className="pr-2 font-medium">{m.race_plan_live_column_wheel()}</th>
      <th className="pr-2 font-medium">{m.race_plan_live_column_tyre_change()}</th>
      <th className="pr-2 font-medium">{m.race_plan_live_column_change_verdict()}</th>
      <th className="pr-2 font-medium">{m.race_plan_live_column_compound()}</th>
      <th className="font-medium">{m.race_plan_live_column_compound_verdict()}</th>
    </tr></thead>
    <tbody>
      {WHEELS.map((wheel, index) => {
        const verdict = verdicts[index] ?? { change: "not-checked", compound: "not-checked" } as const;
        return <tr key={wheel} data-testid={`${testPrefix}-${index}`} data-change={verdict.change} data-compound-verdict={verdict.compound}>
          <td className="pr-2">{wheel}</td>
          <td className="pr-2">{tyreChangeText(changed[index] ?? null, m)}</td>
          <td className="pr-2">{verdictText(verdict.change, m)}</td>
          <td className="pr-2">{compoundLabel(compounds[index] ?? null, m)}</td>
          <td>{verdictText(verdict.compound, m)}</td>
        </tr>;
      })}
    </tbody>
  </table>;
}

export function LiveRacePlanPanel({ snapshot, plan }: { snapshot: RaceStrategySnapshot; plan: RacePlan }) {
  const m = liveMessages(rawM);
  const [adopting, setAdopting] = useState(false);
  const [adoptError, setAdoptError] = useState<"stale" | "failed" | null>(null);
  const keep = useKeepRacePlan();
  const execution = snapshot.execution;
  if (!execution) return null;
  const isAuto = plan.origin === "auto";
  const autoPlan = snapshot.autoPlan;
  const replacement = execution.replacement;
  const lastStop = execution.stops.at(-1) ?? null;
  const entries = snapshot.pitLaneEntries;
  const adopt = async () => {
    if (!execution.recalculated || adopting) return;
    setAdopting(true);
    setAdoptError(null);
    try {
      const result = await raceStrategyApi.adoptRecalculated(plan.gameId, execution.planId, { sessionId: execution.sessionId, executionRevision: execution.executionRevision, planUpdatedAt: execution.planUpdatedAt });
      if (result.ok) {
        RacePlanSchema.parse(result.data);
        return;
      }
      if (result.status === 409) {
        setAdoptError("stale");
        try {
          const refreshed = RaceStrategySnapshotSchema.parse(await raceStrategyApi.strategySnapshot(plan.gameId, execution.sessionId));
          telemetryStore.actions.setRaceStrategySnapshot(refreshed);
        } catch { /* message remains until the next snapshot arrives */ }
        return;
      }
      setAdoptError("failed");
    } catch {
      setAdoptError("failed");
    } finally {
      setAdopting(false);
    }
  };
  return <section data-testid="live-plan-execution" aria-label={plan.name} className="min-w-0 space-y-2 rounded-xl border border-app-border bg-app-surface p-3">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <h3 className="break-words text-sm font-semibold text-app-text">{plan.name}</h3>
      <ConfidenceBadges plan={plan} m={m} />
    </div>
    {isAuto && <div data-testid="live-plan-auto" className="min-w-0 space-y-2">
      {autoPlan?.state === "provisional" && <p data-testid="live-plan-auto-provisional" className="text-xs text-app-text-secondary">{m.race_plan_auto_provisional({ laps: autoPlan.lockAtMeasuredLaps })}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="app-primary" size="app-sm" data-testid="live-plan-auto-keep" disabled={keep.isPending} onClick={() => keep.mutate({ id: plan.id, gameId: plan.gameId, sessionId: snapshot.sessionId })}>{m.race_plan_auto_keep()}</Button>
        <RacePlanPicker gameId={plan.gameId} carId={plan.carId} trackId={plan.trackId} pi={plan.pi} activePlanId={execution.planId} triggerLabel={m.race_plan_auto_choose()} />
      </div>
      {keep.isError && <p role="alert" data-testid="live-plan-auto-keep-error" className="text-xs text-status-danger">
        {keep.error instanceof KeepRacePlanError && keep.error.status === 409 ? m.race_plan_auto_keep_stale() : m.race_plan_auto_keep_failed()}
      </p>}
    </div>}
    {keep.isSuccess && !isAuto && <p role="status" data-testid="live-plan-auto-kept" className="text-xs text-status-success">{m.race_plan_auto_kept()}</p>}
    {typeof execution.liveFinishLap === "number" && <p data-testid="live-plan-finish-lap" className="text-xs font-semibold text-app-text">{m.race_plan_live_finish_lap({ lap: execution.liveFinishLap })}</p>}
    {replacement && <div data-testid="live-plan-replacement" className="min-w-0 space-y-2 rounded-lg border border-app-border p-2 text-xs text-app-text-secondary">
      <p>{m.race_plan_live_replacement({ lap: replacement.lap, reason: offPlanReasonText(replacement.reason, m) })}</p>
      <RacePlanPicker gameId={plan.gameId} carId={plan.carId} trackId={plan.trackId} pi={plan.pi} activePlanId={execution.planId} highlightPlanId={execution.originalPlanId} triggerLabel={m.race_plan_live_return_original()} />
    </div>}
    {execution.recalculated && <div data-testid="live-plan-recalculated" className="min-w-0 space-y-1 rounded-lg border border-app-border p-2">
      <p className="text-xs font-semibold text-app-text">{m.race_plan_live_recalculated_title()}</p>
      <p className="text-xs text-app-text-secondary">{execution.recalculated.label}</p>
      {execution.active === "recalculated"
        ? <p role="status" className="text-xs text-status-success">{m.race_plan_live_adopted()}</p>
        : <Button variant="app-primary" size="app-sm" data-testid="live-plan-adopt" disabled={adopting} onClick={() => void adopt()}>{m.race_plan_live_adopt()}</Button>}
      {adoptError && <p role="alert" data-testid="live-plan-adopt-error" className="text-xs text-status-danger">
        {adoptError === "stale" ? m.race_plan_live_adopt_stale() : m.race_plan_live_adopt_error()}
      </p>}
    </div>}
    {lastStop && <div data-testid="live-plan-last-stop" className="min-w-0 space-y-1">
      <p className="text-xs font-semibold text-app-text">{m.race_plan_live_last_stop()} · {m.race_plan_live_pit_lap({ lap: lastStop.lap })}</p>
      <WheelRows verdicts={lastStop.tyreVerdict} compounds={lastStop.fittedCompounds} changed={lastStop.service.tyresChanged} m={m} testPrefix="live-plan-last-stop-wheel" />
    </div>}
    {entries.length > 0 && <div data-testid="live-plan-pit-entries" className="min-w-0 space-y-1">
      <p className="text-xs font-semibold text-app-text">{m.race_plan_live_pit_entries()}</p>
      <ul className="space-y-1 text-xs">
        {entries.map((entry, index) => <li key={`${entry.lap}-${entry.kind}-${index}`} data-testid="live-plan-pit-entry" data-kind={entry.kind} className="flex flex-wrap gap-x-2 text-app-text-secondary">
          <span className="font-medium text-app-text">{pitEntryKindText(entry.kind, m)}</span>
          <span>{m.race_plan_live_pit_lap({ lap: entry.lap })}</span>
          <span>{m.race_plan_live_pit_stationary({ seconds: entry.stationarySeconds.toFixed(1) })}</span>
          <span>{entry.lossSeconds == null ? m.race_plan_live_pit_lost_unknown() : m.race_plan_live_pit_lost({ seconds: entry.lossSeconds.toFixed(1) })}</span>
          {entry.penaltySeconds != null && <span data-testid="live-plan-pit-entry-penalty">{m.race_plan_live_pit_penalty({ seconds: entry.penaltySeconds.toFixed(1) })}</span>}
        </li>)}
      </ul>
    </div>}
  </section>;
}
