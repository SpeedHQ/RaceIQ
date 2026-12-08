import { Link } from "@tanstack/react-router";
import { useId } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveStrategy, MetricRate } from "@raceiq/shared/racing/live/strategy";
import { useRaceStrategyHost } from "./host";
import type { RaceStrategyMessages } from "../contracts";
import { useStrategyFormat } from "./strategy-format";
import { StrategyHistory } from "./StrategyHistory";
import { getGame } from "@raceiq/shared/games/registry";
import { LiveRaceStrategy } from "./LiveRaceStrategy";
import { supportsRaceRefueling } from "../contracts/race-rules";

export type TireReading = {
  label: "FL" | "FR" | "RL" | "RR";
  health: number | null;
  healthColor: string;
  wearPerLap: string | null;
  toCliff: number | null;
  toDead: number | null;
  cliffPct: number | null;
  deadPct: number | null;
};

type Marker = { kind: "now" | "fuel" | "cliff" | "dead"; lap: number; laps: number };
type RateText = (rate: MetricRate) => string;

interface Timeline {
  horizon: number | null;
  fuelLaps: number | null;
  firstCliff: number | null;
  firstDead: number | null;
  markers: Marker[];
  lanes: Map<Marker["kind"], number>;
  graphRange: number;
  rangeEnd: number | null;
}

function formatLaps(value: number | null, m: RaceStrategyMessages) {
  return value == null || !Number.isFinite(value) || value < 0 ? m.strategy_unavailable() : value.toFixed(1);
}

function thresholdHeader(label: string, values: (number | null)[], m: RaceStrategyMessages) {
  const present = values.filter((value): value is number => value != null && Number.isFinite(value));
  const unique = [...new Set(present)];
  if (present.length === 0) return `${label} ${m.strategy_unavailable()}`;
  return unique.length === 1 && present.length === values.length ? `${label} ${unique[0]}%` : `${label} · ${m.pit_mixed_thresholds()}`;
}

function earliestLaps(values: readonly (number | null)[]): number | null {
  const valid = values.filter((value): value is number => value != null && Number.isFinite(value) && value >= 0);
  return valid.length ? Math.min(...valid) : null;
}

function liveFuelRateText(strategy: LiveStrategy | null, pit: LivePitData | null, fuelUnit: string, m: RaceStrategyMessages, strategyRateText: RateText): string | null {
  const strategyFuelRate = strategy?.fuel.value;
  if (strategy && strategyFuelRate != null && Number.isFinite(strategyFuelRate) && strategyFuelRate >= 0) return strategyRateText(strategy.fuel);
  const liveFuelRate = pit?.fuelPerLap;
  if (liveFuelRate == null || !Number.isFinite(liveFuelRate) || liveFuelRate <= 0) return null;
  return fuelUnit === "L" ? m.strategy_rate_litres({ value: liveFuelRate.toFixed(2) }) : m.strategy_rate_points({ value: (liveFuelRate * 100).toFixed(1) });
}

function remainingFuelLaps(gameId: GameId, validFuelRate: boolean, pit: LivePitData | null): number | null {
  const laps = pit?.fuelLapsRemaining;
  return supportsRaceRefueling(gameId) && validFuelRate && laps != null && Number.isFinite(laps) && laps >= 0 ? laps : null;
}

/** Stacks marker labels into lanes so labels closer than their width do not overlap. */
function markerLanes(markers: readonly Marker[], graphRange: number): Map<Marker["kind"], number> {
  const laneEnds: number[] = [];
  const lanes = new Map<Marker["kind"], number>();
  for (const marker of [...markers].sort((a, b) => a.laps - b.laps)) {
    const x = marker.laps / graphRange * 600;
    let lane = laneEnds.findIndex((end) => x >= end);
    if (lane < 0) lane = laneEnds.length;
    laneEnds[lane] = x + 150;
    lanes.set(marker.kind, lane);
  }
  return lanes;
}

function timeline(currentLap: number | null, fuelLaps: number | null, tires: readonly TireReading[]): Timeline {
  const horizon = currentLap != null && Number.isFinite(currentLap) && currentLap >= 1 ? currentLap : null;
  const firstCliff = earliestLaps(tires.map((tire) => tire.toCliff));
  const firstDead = earliestLaps(tires.map((tire) => tire.toDead));
  const projectionLaps = [fuelLaps, firstCliff, firstDead].filter((value): value is number => value != null);
  const displayLaps = Math.max(8, Math.ceil(Math.max(...projectionLaps, 0) + 2));
  const optional = (kind: Marker["kind"], laps: number | null): Marker[] => laps == null || horizon == null ? [] : [{ kind, lap: horizon + laps, laps }];
  const markers: Marker[] = horizon == null ? [] : [{ kind: "now", lap: horizon, laps: 0 }, ...optional("fuel", fuelLaps), ...optional("cliff", firstCliff), ...optional("dead", firstDead)];
  const maxMarkerLaps = Math.max(displayLaps, ...projectionLaps);
  const graphRange = maxMarkerLaps > displayLaps ? Math.ceil(maxMarkerLaps) : displayLaps;
  return { horizon, fuelLaps, firstCliff, firstDead, markers, lanes: markerLanes(markers, graphRange), graphRange, rangeEnd: horizon == null ? null : horizon + graphRange };
}

function hasPitEstimate(pit: LivePitData | null): pit is LivePitData & { pitInLaps: number } {
  return pit?.pitInLaps != null && Number.isFinite(pit.pitInLaps) && pit.pitInLaps >= 0;
}

function limiterText(gameId: GameId, pit: LivePitData | null, m: RaceStrategyMessages): string {
  if (pit?.limitedBy === "fuel") return supportsRaceRefueling(gameId) ? m.pit_timeline_fuel_first() : m.pit_timeline_projection_unavailable();
  if (pit?.limitedBy === "tires") return m.pit_timeline_tires_first();
  return pit?.limitedBy === null && hasPitEstimate(pit) ? m.pit_timeline_no_limiter() : m.pit_timeline_projection_unavailable();
}

function markerTitle(kind: Marker["kind"], m: RaceStrategyMessages): string {
  if (kind === "now") return m.pit_timeline_now();
  if (kind === "fuel") return m.pit_timeline_fuel_limit();
  return kind === "cliff" ? m.pit_timeline_first_cliff() : m.pit_timeline_first_dead();
}

function markerPlacement(position: number): { left: string; transform: string } {
  if (position <= 0.11) return { left: "12px", transform: "none" };
  if (position >= 0.89) return { left: "calc(100% - 12px)", transform: "translateX(-100%)" };
  return { left: `calc(12px + (100% - 24px) * ${position})`, transform: "translateX(-50%)" };
}

function markerColor(kind: Marker["kind"]): string {
  if (kind === "fuel") return "bg-(--severity-caution)";
  return kind === "dead" ? "bg-app-text-dim" : "bg-app-accent";
}

function sourceText(source: MetricRate["source"], m: RaceStrategyMessages): string {
  if (source === "history") return m.strategy_historical_evidence();
  return source === "current-stint" ? m.strategy_current_stint() : m.strategy_unavailable();
}

function lapAt(horizon: number, laps: number | null, m: RaceStrategyMessages): string {
  return laps == null ? m.strategy_unavailable() : (horizon + laps).toFixed(1);
}

function chartDescription(gameId: GameId, line: Timeline & { horizon: number }, m: RaceStrategyMessages): string {
  const { horizon } = line;
  if (supportsRaceRefueling(gameId)) {
    return m.pit_timeline_chart_description({ now: String(horizon), end: String(line.rangeEnd), fuel: lapAt(horizon, line.fuelLaps, m), cliff: lapAt(horizon, line.firstCliff, m), dead: lapAt(horizon, line.firstDead, m) });
  }
  return `${m.pit_timeline_lap({ lap: horizon })}; ${m.pit_cliff()} ${lapAt(horizon, line.firstCliff, m)}; ${m.pit_dead()} ${lapAt(horizon, line.firstDead, m)}`;
}

function MarkerLabel({ marker, line, m }: { marker: Marker; line: Timeline; m: RaceStrategyMessages }) {
  const lane = line.lanes.get(marker.kind) ?? 0;
  const { left, transform } = markerPlacement(marker.laps / line.graphRange);
  return <span className="absolute z-10 w-32 text-center text-xs leading-tight" style={{ left, transform, top: `${Math.floor(lane / 2) * 42 + (lane % 2 ? 205 : 0)}px` }}>
    <strong className="block font-semibold text-app-text">{markerTitle(marker.kind, m)}</strong>
    <span className="block text-app-text-muted">{marker.kind === "now" ? m.pit_timeline_lap({ lap: marker.lap }) : m.pit_timeline_marker_value({ lap: marker.lap.toFixed(1), laps: formatLaps(marker.laps, m) })}</span>
  </span>;
}

function TimelineChart({ gameId, line, m }: { gameId: GameId; line: Timeline & { horizon: number }; m: RaceStrategyMessages }) {
  const { horizon, graphRange } = line;
  return <div className="mt-4 overflow-x-auto rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent" role="group" aria-label={m.pit_timeline_horizon_scroll()} tabIndex={0}>
    <div className="relative mx-auto h-[330px] min-w-[600px] px-3" role="img" aria-label={chartDescription(gameId, line, m)}>
      <div className="absolute inset-x-3 top-[164px] h-1 rounded-full bg-app-border" />
      {Array.from({ length: 7 }, (_, index) => {
        const position = index / 6;
        const lap = horizon + graphRange * position;
        return <div key={index} className="absolute top-[159px] h-3 w-px bg-app-text-dim/50" style={{ left: `calc(12px + (100% - 24px) * ${position})` }}><span className="absolute left-1/2 top-5 -translate-x-1/2 whitespace-nowrap text-xs text-app-text-muted">{lap.toFixed(0)}</span></div>;
      })}
      {line.markers.map((marker) => <div key={`stem-${marker.kind}`} className={`absolute top-[74px] h-[92px] w-px ${markerColor(marker.kind)}`} style={{ left: `calc(12px + (100% - 24px) * ${marker.laps / graphRange})` }}><span className={`absolute -left-[7px] top-[85px] size-3.5 rounded-full border-2 border-app-surface ${markerColor(marker.kind)}`} /></div>)}
      {line.markers.map((marker) => <MarkerLabel key={marker.kind} marker={marker} line={line} m={m} />)}
      <div className="absolute inset-x-3 top-[298px] flex justify-between text-xs text-app-text-muted"><span>{m.pit_timeline_current_lap()}</span><span>{m.pit_timeline_end_label({ lap: String(line.rangeEnd), laps: String(graphRange) })}</span></div>
    </div>
  </div>;
}

function HorizonSection({ titleId, gameId, pit, line, m }: { titleId: string; gameId: GameId; pit: LivePitData | null; line: Timeline; m: RaceStrategyMessages }) {
  const { horizon } = line;
  const pitIn = hasPitEstimate(pit) && (supportsRaceRefueling(gameId) || pit.limitedBy !== "fuel") ? m.pit_timeline_pit_in({ laps: pit.pitInLaps.toFixed(1) }) : m.strategy_unavailable();
  return <section aria-labelledby={`${titleId}-horizon`} className="rounded-xl border border-app-border bg-app-bg p-4 sm:p-5">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 id={`${titleId}-horizon`} className="text-sm font-semibold uppercase tracking-wide">{m.pit_timeline_horizon()}</h2><p className="mt-1 text-xs text-app-text-muted">{m.pit_timeline_horizon_note()}</p></div>
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-app-text-muted">{supportsRaceRefueling(gameId) && <span><i className="mr-1 inline-block size-2.5 rounded-full bg-(--severity-caution)" />{m.pit_timeline_fuel_limit()}</span>}<span><i className="mr-1 inline-block size-2.5 rounded-full bg-app-accent" />{m.pit_cliff()}</span><span><i className="mr-1 inline-block size-2.5 rounded-full bg-app-text-dim" />{m.pit_dead()}</span></div>
    </div>
    {horizon == null ? <p role="status" className="mt-4 text-sm text-app-text-muted">{m.pit_timeline_lap_unavailable()}</p> : <TimelineChart gameId={gameId} line={{ ...line, horizon }} m={m} />}
    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-app-border pt-3 text-sm text-app-text-muted"><span>{limiterText(gameId, pit, m)}</span><strong className="font-semibold text-app-text">{pitIn}</strong></div>
  </section>;
}

function strategyStatusText(strategy: LiveStrategy | null, m: RaceStrategyMessages): string {
  if (strategy?.fuel.provisional) return m.race_result_provisional();
  return strategy?.fuel.source ? m.pit_timeline_estimate_current() : m.strategy_unavailable();
}

function SummaryCards({ gameId, fuelAmount, fuelUnit, fuelRate, line, strategy, tires, m }: {
  gameId: GameId; fuelAmount: number | null; fuelUnit: string; fuelRate: string | null; line: Timeline; strategy: LiveStrategy | null; tires: TireReading[]; m: RaceStrategyMessages;
}) {
  const thresholds = (kind: "cliffPct" | "deadPct") => tires.map((tire) => tire[kind]);
  const firstTire = tires.find((tire) => tire.toCliff === line.firstCliff)?.label ?? "—";
  return <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
    <section className="rounded-xl border border-app-border bg-app-surface p-4"><div className="text-xs font-semibold uppercase tracking-wide text-app-text-muted">{m.pit_timeline_fuel_remaining()}</div><strong className="mt-1 block text-2xl font-mono tabular-nums">{fuelAmount == null ? m.strategy_unavailable() : `${fuelAmount.toFixed(fuelUnit === "L" ? 1 : 0)} ${fuelUnit}`}</strong><p className="mt-1 text-sm text-app-text-muted">{fuelRate != null ? m.pit_timeline_fuel_rate({ rate: fuelRate }) : m.pit_timeline_rate_unavailable()}</p>{supportsRaceRefueling(gameId) && <span className="mt-2 inline-flex rounded-full bg-app-bg px-2.5 py-1 text-xs font-semibold text-app-text-secondary">{line.fuelLaps == null ? m.pit_timeline_projection_unavailable() : m.pit_timeline_laps_remaining({ laps: formatLaps(line.fuelLaps, m) })}</span>}</section>
    <section className="rounded-xl border border-app-border bg-app-surface p-4"><div className="text-xs font-semibold uppercase tracking-wide text-app-text-muted">{m.pit_timeline_stint_estimate()}</div><strong className="mt-1 block text-2xl font-mono tabular-nums">{line.horizon == null ? m.strategy_unavailable() : m.pit_timeline_lap({ lap: line.horizon })}</strong><p className="mt-1 text-sm text-app-text-muted">{strategy ? m.pit_timeline_eligible_laps({ count: strategy.fuel.eligibleLaps }) : m.pit_timeline_stint_unavailable()}</p><span className="mt-2 inline-flex rounded-full bg-app-bg px-2.5 py-1 text-xs font-semibold text-app-text-secondary">{strategyStatusText(strategy, m)}</span></section>
    <section className="rounded-xl border border-app-border bg-app-surface p-4 sm:col-span-2 lg:col-span-1"><div className="text-xs font-semibold uppercase tracking-wide text-app-text-muted">{m.pit_timeline_thresholds()}</div><strong className="mt-1 block text-lg font-mono tabular-nums">{thresholdHeader(m.pit_cliff(), thresholds("cliffPct"), m)}</strong><p className="text-sm text-app-text-muted">{thresholdHeader(m.pit_dead(), thresholds("deadPct"), m)}</p><span className="mt-2 inline-flex rounded-full bg-app-bg px-2.5 py-1 text-xs font-semibold text-app-text-secondary">{line.firstCliff == null ? m.pit_timeline_cliff_unavailable() : m.pit_timeline_first_tire({ wheel: firstTire })}</span></section>
  </div>;
}

function thresholdCell(mixed: boolean, pct: number | null, laps: number | null, m: RaceStrategyMessages): string {
  return mixed && pct != null ? `${pct}% · ${formatLaps(laps, m)}` : formatLaps(laps, m);
}

function TireReadingsTable({ titleId, tires, m }: { titleId: string; tires: TireReading[]; m: RaceStrategyMessages }) {
  const cliffs = tires.map((tire) => tire.cliffPct);
  const deads = tires.map((tire) => tire.deadPct);
  const mixedCliff = new Set(cliffs).size > 1;
  const mixedDead = new Set(deads).size > 1;
  return <section aria-labelledby={`${titleId}-tires`}>
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2"><h2 id={`${titleId}-tires`} className="text-sm font-semibold uppercase tracking-wide">{m.pit_timeline_tire_readings()}</h2><span className="text-xs text-app-text-muted">{m.pit_timeline_reading_note()}</span></div>
    <div className="overflow-x-auto rounded-xl border border-app-border"><table className="w-full min-w-[650px] border-collapse text-right text-sm"><caption className="sr-only">{m.pit_timeline_tire_readings()}</caption><thead className="bg-app-bg text-xs uppercase tracking-wide text-app-text-muted"><tr><th scope="col" className="px-3 py-2 text-left">{m.pit_timeline_corner()}</th><th scope="col" className="px-3 py-2">{m.pit_health()}</th><th scope="col" className="px-3 py-2">{m.pit_wear_lap()}</th><th scope="col" className="px-3 py-2">{thresholdHeader(m.pit_cliff(), cliffs, m)}</th><th scope="col" className="px-3 py-2">{thresholdHeader(m.pit_dead(), deads, m)}</th></tr></thead><tbody>{tires.map((tire) => <tr key={tire.label} className="border-t border-app-border"><th scope="row" className="px-3 py-2 text-left font-semibold">{tire.label}</th><td className="px-3 py-2 font-mono tabular-nums" style={{ color: tire.healthColor }}>{tire.health == null ? m.strategy_unavailable() : `${tire.health.toFixed(0)}%`}</td><td className="px-3 py-2 font-mono tabular-nums">{tire.wearPerLap == null ? m.strategy_unavailable() : `${tire.wearPerLap}%`}</td><td className="px-3 py-2 font-mono tabular-nums">{thresholdCell(mixedCliff, tire.cliffPct, tire.toCliff, m)}</td><td className="px-3 py-2 font-mono tabular-nums">{thresholdCell(mixedDead, tire.deadPct, tire.toDead, m)}</td></tr>)}</tbody></table></div>
  </section>;
}

function ProjectionEvidence({ strategy, m, strategyRateText }: { strategy: LiveStrategy | null; m: RaceStrategyMessages; strategyRateText: RateText }) {
  return <details className="rounded-xl border border-app-border bg-app-surface"><summary className="cursor-pointer px-4 py-3 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent">{m.pit_timeline_projection_evidence()}</summary><div className="space-y-2 border-t border-app-border px-4 py-3 text-sm text-app-text-muted"><p>{strategy ? `${m.pit_timeline_fuel_rate({ rate: strategyRateText(strategy.fuel) })} · ${m.strategy_eligible_laps({ count: strategy.fuel.eligibleLaps })} · ${sourceText(strategy.fuel.source, m)}` : m.pit_timeline_evidence_unavailable()}</p>{strategy?.tires.map((rate, index) => <p key={index}>{(["FL", "FR", "RL", "RR"] as const)[index]} · {strategyRateText(rate)} · {m.strategy_eligible_laps({ count: rate.eligibleLaps })} · {sourceText(rate.source, m)}</p>)}<p>{m.pit_timeline_projection_note()}</p></div></details>;
}

export function PitEstimateDialog({ gameId, sessionId, currentLap, carId, trackId, pi, pit, fuelAmount, fuelUnit, strategy, tires, historyDriverKey }: {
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
}) {
  const { m, Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } = useRaceStrategyHost();
  const { strategyRateText } = useStrategyFormat();
  const titleId = useId();
  const fuelRate = liveFuelRateText(strategy, pit, fuelUnit, m, strategyRateText);
  const line = timeline(currentLap, remainingFuelLaps(gameId, fuelRate != null, pit), tires);

  return <Dialog>
    <DialogTrigger render={<Button variant="outline" size="sm" className="shrink-0">{m.pit_timeline_open()}</Button>} />
    <DialogContent size="wide" className="flex max-h-[90dvh] min-w-0 flex-col gap-0 overflow-clip p-0">
      <DialogHeader className="shrink-0 border-b border-app-border px-5 py-4 pr-12 sm:px-7">
        <DialogTitle id={titleId} className="text-2xl font-semibold tracking-tight">{m.pit_timeline_title()}</DialogTitle>
        <DialogDescription>{m.pit_timeline_description()}</DialogDescription>
      </DialogHeader>
      <div className="min-h-0 min-w-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
        <HorizonSection titleId={titleId} gameId={gameId} pit={pit} line={line} m={m} />

        <SummaryCards gameId={gameId} fuelAmount={fuelAmount} fuelUnit={fuelUnit} fuelRate={fuelRate} line={line} strategy={strategy} tires={tires} m={m} />

        <TireReadingsTable titleId={titleId} tires={tires} m={m} />

        {strategy?.persistence === "error" && <p role="alert" data-testid="strategy-persistence-error" className="text-status-danger">{m.strategy_persistence_error()}</p>}
        <ProjectionEvidence strategy={strategy} m={m} strategyRateText={strategyRateText} />
        <details className="rounded-xl border border-app-border bg-app-surface"><summary className="cursor-pointer px-4 py-3 font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent">{m.pit_timeline_projection_history()}</summary><div className="border-t border-app-border p-4">{sessionId == null ? <p className="text-sm text-app-text-muted">{m.strategy_history_empty()}</p> : <StrategyHistory key={`${gameId}:${sessionId}`} gameId={gameId} currentSessionId={sessionId} defaultDriverKey={historyDriverKey} />}</div></details>
        <details className="rounded-xl border border-app-border bg-app-surface">
          <summary className="cursor-pointer px-4 py-3 font-semibold focus-visible:outline-2 focus-visible:outline-app-accent">{m.race_plan_title()}</summary>
          <div className="space-y-4 border-t border-app-border p-4">
            <LiveRaceStrategy gameId={gameId} carId={carId} trackId={trackId} pi={pi} currentLap={currentLap} />
            <Link className="inline-block text-sm text-app-accent underline" to="/$gameid/strategy" params={{ gameid: getGame(gameId).routePrefix }}>{m.race_plan_title()}</Link>
          </div>
        </details>
      </div>
    </DialogContent>
  </Dialog>;
}
