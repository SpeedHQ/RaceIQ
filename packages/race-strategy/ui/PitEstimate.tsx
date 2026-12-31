import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { upcomingStopLaps } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { m } from "@raceiq/client-platform/messages";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import type { AdherenceResource } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import { supportsRaceRefueling } from "@raceiq/race-strategy-core/contracts/race-rules";
import { AutoPlanBadge } from "./AutoPlanBadge";
import { AutoPlanStatusText } from "./AutoPlanStatusText";
import { LiveDamageSection } from "./LiveDamageSection";
import { liveMessages } from "./live-messages";
import { LiveRacePlanPanel } from "./LiveRacePlanPanel";
import { type LiveFuel, type LiveStrategyState, useLiveStrategyState } from "./live-strategy-state";
import { PitEstimateDialog } from "./PitEstimateDialog";
import { PitEstimateHeader } from "./PitEstimateHeader";
import { RacePlanPicker } from "./RacePlanPicker";
import { RaceStatusPanel } from "./RaceStatusPanel";
import { StrategyAdherence } from "./StrategyAdherence";
import { StrategyEventList } from "./StrategyEventList";
import { fuelValueText } from "./strategy-format";
import { FuelGauge, TireHealthGauges } from "./StrategyGauges";
import { useSupportsStrategy } from "./strategy-support";

interface PitEstimateProps {
  packet?: TelemetryPacket;
  view?: LiveTelemetryView;
  pit: LivePitData | null;
}

/** Plan picker and strategy timeline for the live car. */
export function StrategyPlanActions({ state, planLabel, buttonClassName, timelineIcon }: { state: LiveStrategyState; planLabel?: string; buttonClassName?: string; timelineIcon?: boolean }) {
  const supportsStrategy = useSupportsStrategy();
  const { gameId, identity, activePlan, model, snapshot, fuel } = state;
  const execution = snapshot?.execution ?? null;
  return <div className="flex items-center gap-2">
    {supportsStrategy && <RacePlanPicker gameId={gameId} carId={identity.carId} trackId={identity.trackId} pi={identity.pi} activePlanId={snapshot ? (execution?.planId ?? activePlan?.id ?? null) : null} triggerLabel={planLabel} triggerClassName={buttonClassName} />}
    <PitEstimateDialog
      gameId={gameId}
      sessionId={state.sessionId}
      currentLap={identity.lap}
      carId={identity.carId}
      trackId={identity.trackId}
      pi={identity.pi}
      pit={state.pit}
      fuelAmount={fuel.available ? fuel.display.amount : null}
      fuelUnit={fuel.display.unit}
      strategy={state.strategy}
      tires={state.tires}
      historyDriverKey={state.historyDriverKey}
      activePlan={activePlan}
      triggerClassName={buttonClassName}
      triggerIcon={timelineIcon}
      adherence={activePlan && model ? <StrategyAdherence
        model={model}
        currentLap={model.currentPosition}
        currentFuelUnit={activePlan.fuelUnit === "L" ? " L" : "%"}
        historyRecent={state.historyRecent}
        historyWarning={state.failed}
        usesFuel={supportsRaceRefueling(gameId)}
        testId="strategy-adherence-widget"
        windowTestId="strategy-adherence-widget-window"
        remainingStopLaps={upcomingStopLaps(execution)}
      /> : null}
    />
  </div>;
}

/** Whether the plan was made automatically, or why no automatic plan exists. */
export function AutoPlanState({ state }: { state: LiveStrategyState }) {
  if (state.activePlan) return state.activePlan.origin === "auto" ? <AutoPlanBadge /> : null;
  return state.snapshot?.autoPlan ? <AutoPlanStatusText autoPlan={state.snapshot.autoPlan} /> : null;
}

/** Fuel left, consumption and laps, without a frame. */
export function FuelReadings({ fuel, fuelRate, fuelLapsRemaining, adherence, startingFuel, m }: {
  fuel: LiveFuel; fuelRate: string; fuelLapsRemaining: number | null; adherence?: AdherenceResource; startingFuel: string; m: RaceStrategyMessages;
}) {
  const lapsRemaining = fuelLapsRemaining != null && Number.isFinite(fuelLapsRemaining) && fuelLapsRemaining >= 0 ? fuelLapsRemaining : null;
  return <div className="flex flex-col items-center gap-1.5 p-3">
    <dl className="flex items-baseline justify-center gap-2 text-sm">
      <dt className="text-app-text-secondary">{m.race_plan_start_fuel()}</dt>
      <dd className="font-mono text-base font-semibold tabular-nums text-app-text">{startingFuel}</dd>
    </dl>
    <FuelGauge fuel={fuel} adherence={adherence} m={m} />
    <p className="font-mono text-xl font-bold tabular-nums text-app-text-secondary">{m.pit_timeline_fuel_rate({ rate: fuelRate })}</p>
    {lapsRemaining != null && <p data-testid="fuel-laps-remaining" className="text-sm text-app-text-muted">{m.pit_timeline_laps_remaining({ laps: lapsRemaining.toFixed(1) })}</p>}
  </div>;
}

export function ReturnToOriginalPlan({ state }: { state: LiveStrategyState }) {
  const { gameId, identity } = state;
  const execution = state.snapshot?.execution;
  if (!execution?.replacement || !state.activePlan) return null;
  return <RacePlanPicker gameId={gameId} carId={identity.carId} trackId={identity.trackId} pi={identity.pi} activePlanId={execution.planId} highlightPlanId={execution.originalPlanId} triggerLabel={liveMessages(m).race_plan_live_return_original()} />;
}

function LiveStatusPanel({ state, withReplacement }: { state: LiveStrategyState; withReplacement?: boolean }) {
  const { activePlan, snapshot } = state;
  const execution = snapshot?.execution ?? null;
  return <RaceStatusPanel pit={state.pit} status={state.planner.status} pitBadge={state.pitBadge} m={m} fuelUnit={state.fuel.display.unit === "L" ? "L" : "tankFraction"} execution={execution} plan={activePlan} limits={snapshot?.limits ?? null}
    replacementAction={withReplacement ? <ReturnToOriginalPlan state={state} /> : undefined} />;
}

/** Server-computed fuel and tire estimates with the race plan, in one panel. */
export function PitEstimate({ packet, view, pit }: PitEstimateProps) {
  const supportsStrategy = useSupportsStrategy();
  const state = useLiveStrategyState({ packet, view, pit });
  if (!state) return null;
  const { activePlan, model, planner, snapshot } = state;
  return (
    <div data-testid={activePlan ? "race-strategy-live" : "pit-estimate-live"} className="min-w-0 text-sm">
      <PitEstimateHeader title={m.race_plan_title()} status={<AutoPlanState state={state} />}>
        <StrategyPlanActions state={state} />
      </PitEstimateHeader>
      <div data-testid="pit-overview-row" className="grid min-w-0 grid-cols-1 border-b border-app-border sm:grid-cols-2">
        <section data-testid="fuel-remaining-panel" className="min-w-0 border-b border-app-border sm:border-r sm:border-b-0 sm:border-app-border">
          <PitEstimateHeader title={m.label_fuel()} />
          <FuelReadings fuel={state.fuel} fuelRate={state.fuelRate} fuelLapsRemaining={state.pit?.fuelLapsRemaining ?? null} adherence={model?.fuel} startingFuel={fuelValueText(planner.fuel.startingFuel, planner.fuel.unit, m)} m={m} />
        </section>
        <LiveStatusPanel state={state} withReplacement />
      </div>
      <section data-testid="pit-estimate-panel" className="min-w-0">
        <div className="space-y-2 p-3">
          {state.strategy?.persistence === "error" && <p role="alert" data-testid="strategy-persistence-error" className="text-status-danger">{m.strategy_persistence_error()}</p>}
          {activePlan && snapshot?.execution && <LiveRacePlanPanel snapshot={snapshot} plan={activePlan} />}
          {snapshot && <LiveDamageSection damage={snapshot.damage} />}
          {snapshot && <StrategyEventList sessionId={snapshot.sessionId} testId="live-plan-events" itemTestId="live-plan-event" limit={8} />}
          {supportsStrategy && !activePlan && <p className="truncate text-xs font-medium text-app-text-muted">{state.planMismatch ? m.race_plan_mismatch() : m.race_plan_none_loaded()}</p>}
          {supportsStrategy && <TireHealthGauges tires={state.tires} m={m} adherence={model?.tires} />}
        </div>
      </section>
    </div>
  );
}

/** The race status card alone, read-only. */
export function LiveRaceStatus({ view, pit }: { view: LiveTelemetryView; pit: LivePitData | null }) {
  const state = useLiveStrategyState({ view, pit });
  return state && <LiveStatusPanel state={state} />;
}
