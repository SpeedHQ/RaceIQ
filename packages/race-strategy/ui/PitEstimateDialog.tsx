import { Link } from "@tanstack/react-router";
import { useId, type ReactNode } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveStrategy, MetricRate } from "@raceiq/shared/racing/live/strategy";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@raceiq/client-ui/dialog";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import { CompactRaceStrategy, LiveRaceStrategy } from "./LiveRaceStrategy";
import { Disclosure } from "./Disclosure";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";
import { useStrategyFormat } from "./strategy-format";
import { StrategyHistory } from "./StrategyHistory";
import { getGame } from "@raceiq/shared/games/registry";
import {
  buildStrategyTimeline,
  liveFuelRateText,
  remainingFuelLaps,
  StrategyHorizonSection,
  StrategySummaryCards,
  StrategyTireReadingsTable,
  type TireReading,
} from "./StrategyTimelineVisuals";

export type { TireReading } from "./StrategyTimelineVisuals";

type RateText = (rate: MetricRate) => string;

function sourceText(source: MetricRate["source"], m: RaceStrategyMessages): string {
  if (source === "history") return m.strategy_historical_evidence();
  return source === "current-stint" ? m.strategy_current_stint() : m.strategy_unavailable();
}

function ProjectionEvidence({ strategy, m, strategyRateText }: { strategy: LiveStrategy | null; m: RaceStrategyMessages; strategyRateText: RateText }) {
  return <Disclosure className="rounded-xl border border-app-border bg-app-surface" summaryClassName="px-4 py-3 font-semibold" summary={m.pit_timeline_projection_evidence()}><div className="space-y-2 border-t border-app-border px-4 py-3 text-sm text-app-text-muted"><p>{strategy ? `${m.pit_timeline_fuel_rate({ rate: strategyRateText(strategy.fuel) })} · ${m.strategy_eligible_laps({ count: strategy.fuel.eligibleLaps })} · ${sourceText(strategy.fuel.source, m)}` : m.pit_timeline_evidence_unavailable()}</p>{strategy?.tires.map((rate, index) => <p key={index}>{(["FL", "FR", "RL", "RR"] as const)[index]} · {strategyRateText(rate)} · {m.strategy_eligible_laps({ count: rate.eligibleLaps })} · {sourceText(rate.source, m)}</p>)}<p>{m.pit_timeline_projection_note()}</p></div></Disclosure>;
}

export function PitEstimateDialog({ gameId, sessionId, currentLap, carId, trackId, pi, pit, fuelAmount, fuelUnit, strategy, tires, historyDriverKey, activePlan, adherence, triggerClassName = "", triggerIcon = false }: {
  gameId: GameId;
  sessionId: number | null;
  currentLap: number | null;
  carId: string | null;
  trackId: string | null;
  pi: number | null;
  pit: LivePitData | null;
  fuelAmount: number | null;
  fuelUnit: string;
  strategy: LiveStrategy | null;
  tires: TireReading[];
  historyDriverKey: string | null;
  activePlan?: RacePlan | null;
  adherence?: ReactNode;
  triggerClassName?: string;
  /** Adds an icon, which stands alone where the workspace is too narrow for the label. */
  triggerIcon?: boolean;
}) {
  const { strategyRateText } = useStrategyFormat();
  const titleId = useId();
  const fuelRate = liveFuelRateText(strategy, pit, fuelUnit, m, strategyRateText);
  const line = buildStrategyTimeline(currentLap, remainingFuelLaps(fuelRate != null, pit), tires);

  return <Dialog>
    <DialogTrigger render={<Button variant="outline" size="sm" title={triggerIcon ? m.pit_timeline_open() : undefined} className={`shrink-0 ${triggerClassName}`}>
      {triggerIcon && <svg aria-hidden="true" viewBox="0 0 16 16" className="size-4 fill-none stroke-current" strokeWidth="1.6" strokeLinecap="round"><path d="M2 4h6M5 8h7M9 12h5" /></svg>}
      <span className={triggerIcon ? "@max-[1399px]/workspace:sr-only" : undefined}>{m.pit_timeline_open()}</span>
    </Button>} />
    <DialogContent size="wide" className="flex max-h-[90dvh] min-w-0 flex-col gap-0 overflow-clip p-0">
      <DialogHeader className="shrink-0 border-b border-app-border px-5 py-4 pr-12 sm:px-7">
        <DialogTitle id={titleId} className="text-2xl font-semibold tracking-tight">{m.pit_timeline_title()}</DialogTitle>
        <DialogDescription>{m.pit_timeline_description()}</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
        {adherence && <Disclosure open className="rounded-xl border border-app-border bg-app-surface" summaryClassName="px-4 py-3 font-semibold" summary={m.race_adherence_title()}>
          <div className="border-t border-app-border p-4">{adherence}</div>
        </Disclosure>}

        <StrategyHorizonSection titleId={titleId} pit={pit} line={line} m={m} />

        <StrategySummaryCards fuelAmount={fuelAmount} fuelUnit={fuelUnit} fuelRate={fuelRate} line={line} strategy={strategy} tires={tires} m={m} />

        <StrategyTireReadingsTable titleId={titleId} tires={tires} m={m} />

        {strategy?.persistence === "error" && <p role="alert" data-testid="strategy-persistence-error" className="text-status-danger">{m.strategy_persistence_error()}</p>}
        <ProjectionEvidence strategy={strategy} m={m} strategyRateText={strategyRateText} />
        <Disclosure className="rounded-xl border border-app-border bg-app-surface" summaryClassName="px-4 py-3 font-semibold" summary={m.pit_timeline_projection_history()}><div className="border-t border-app-border p-4">{sessionId == null ? <p className="text-sm text-app-text-muted">{m.strategy_history_empty()}</p> : <StrategyHistory key={`${gameId}:${sessionId}`} gameId={gameId} currentSessionId={sessionId} defaultDriverKey={historyDriverKey} />}</div></Disclosure>
        <Disclosure className="rounded-xl border border-app-border bg-app-surface" summaryClassName="px-4 py-3 font-semibold" summary={m.race_plan_title()}>
          <div className="space-y-4 border-t border-app-border p-4">
            {activePlan && <CompactRaceStrategy plan={activePlan} currentLap={currentLap} />}
            <LiveRaceStrategy gameId={gameId} carId={carId} trackId={trackId} pi={pi} currentLap={currentLap} />
            <Link className="inline-block text-sm text-app-accent underline" to="/$gameid/strategy" params={{ gameid: getGame(gameId).routePrefix }}>{m.race_plan_title()}</Link>
          </div>
        </Disclosure>
      </div>
    </DialogContent>
  </Dialog>;
}
