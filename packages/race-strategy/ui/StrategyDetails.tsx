import type { ReactNode } from "react";
import { getGame } from "@raceiq/shared/games/registry";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { m } from "@raceiq/client-platform/messages";
import { LiveDamageSection } from "./LiveDamageSection";
import { LiveRacePlanPanel } from "./LiveRacePlanPanel";
import { type LiveStrategyState, strategyFuelUnit, useLiveStrategyState } from "./live-strategy-state";
import { FuelReadings, ReturnToOriginalPlan } from "./PitEstimate";
import { RaceFinishSummary } from "./RaceFinishSummary";
import { ExecutionStatus } from "./RaceStatusPanel";
import { adherenceStateClass, adherenceStateText, reasonText } from "./StrategyAdherence";
import { StrategyEventList } from "./StrategyEventList";
import { fuelValueText } from "./strategy-format";
import { TireHealthGauges } from "./StrategyGauges";

const CARD = "min-w-0 rounded-app-card bg-app-card p-5 text-app-text empty:hidden";
/** Two columns that each end on the same line: the last card takes the space that is left. */
const COLUMN = "flex min-w-0 flex-col gap-3.5 [&>:last-child]:grow";
/** The gauges draw their empty ring in the page's raised surface color, which is invisible on a card. */
const GAUGES = "[--app-surface-alt:var(--app-selected)]";

function TitledCard({ title, children }: { title: string; children: ReactNode }) {
  return <section className={CARD}>
    <h2 className="mb-3 text-app-heading font-semibold">{title}</h2>
    {children}
  </section>;
}

function hasStatus({ activePlan, pit, snapshot }: LiveStrategyState): boolean {
  return (activePlan != null && snapshot?.execution != null) || pit?.raceLapsRemaining != null || pit?.pitRequired === false;
}

/** How far the status can be relied on, and why when it cannot. */
function StatusNotes({ state }: { state: LiveStrategyState }) {
  const { provisional, reason } = state.planner.status;
  const reasonLine = reason ? reasonText(reason, m) : null;
  return <>
    {provisional && <p className="text-status-warning">{m.race_adherence_provisional()}</p>}
    {reasonLine ? <p>{reasonLine}</p> : !state.model && !hasStatus(state) && <p>{m.strategy_gathering()}</p>}
  </>;
}

function RaceStatusCard({ state }: { state: LiveStrategyState }) {
  const { activePlan, fuel, model, pit, snapshot } = state;
  const execution = snapshot?.execution ?? null;
  return <TitledCard title={m.race_status()}>
    <div className="grid min-h-14 content-start gap-2 text-app-subtext text-app-text-secondary">
      {model && <p className={`font-semibold ${adherenceStateClass(model.state)}`}>{adherenceStateText(model.state, m)}</p>}
      <RaceFinishSummary pit={pit} fuelUnit={strategyFuelUnit(fuel)} m={m} />
      {execution && activePlan && <ExecutionStatus execution={execution} plan={activePlan} limits={snapshot?.limits ?? null} replacementAction={<ReturnToOriginalPlan state={state} />} />}
      <StatusNotes state={state} />
    </div>
  </TitledCard>;
}

interface StrategyDetailsProps {
  view: LiveTelemetryView;
  pit: LivePitData | null;
  /** Cards of the page that continue the tire column and the fuel column. */
  left?: ReactNode;
  right?: ReactNode;
}

/** Tires and plan adherence, fuel, damage and race events, for below the live page's first screen. */
export function StrategyDetails({ view, pit, left, right }: StrategyDetailsProps) {
  const state = useLiveStrategyState({ view, pit });
  if (!state) return null;
  const { activePlan, fuel, gameId, model, planner, snapshot } = state;
  const notSent = m.compare_map_not_sent({ game: getGame(gameId).shortName });
  return <div data-testid="strategy-details" className="grid min-w-0 grid-cols-1 gap-3.5 @min-[980px]/workspace:grid-cols-2">
    {state.strategy?.persistence === "error" && <p role="alert" data-testid="strategy-persistence-error" className={`${CARD} col-span-full text-app-subtext text-status-danger`}>{m.strategy_persistence_error()}</p>}
    <div className={COLUMN}>
      <section data-testid="live-tires" className={CARD}>
        <div className={`min-h-50 ${GAUGES}`}><TireHealthGauges tires={state.tires} m={m} adherence={model?.tires} unavailableText={view.tires.wear == null ? notSent : undefined} /></div>
      </section>
      {(hasStatus(state) || state.line.call.phase !== "practice") && <RaceStatusCard state={state} />}
      {left}
    </div>
    <div className={COLUMN}>
      <TitledCard title={m.label_fuel()}>
        {fuel.raw == null
          ? <p className="text-app-subtext text-app-text-secondary">{notSent}</p>
          : <div className={`min-h-54 ${GAUGES}`}><FuelReadings fuel={fuel} fuelRate={state.fuelRate} fuelLapsRemaining={state.pit?.fuelLapsRemaining ?? null} adherence={model?.fuel} startingFuel={fuelValueText(planner.fuel.startingFuel, planner.fuel.unit, m)} m={m} /></div>}
      </TitledCard>
      {right}
    </div>
    <div className="col-span-full flex min-w-0 flex-wrap gap-3.5 [&:not(:has(>:not(:empty)))]:hidden *:flex-1 *:basis-80">
      <section className={CARD}>{activePlan && snapshot && <LiveRacePlanPanel snapshot={snapshot} plan={activePlan} />}</section>
      <section className={CARD}>{snapshot && <LiveDamageSection damage={snapshot.damage} />}</section>
      <section className={CARD}>{snapshot && <StrategyEventList sessionId={snapshot.sessionId} testId="live-plan-events" itemTestId="live-plan-event" limit={8} />}</section>
    </div>
  </div>;
}
