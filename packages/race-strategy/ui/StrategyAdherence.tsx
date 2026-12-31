import { useId } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { getGame } from "@raceiq/shared/games/registry";
import type { TireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import type { FourWheels, LiveStrategy, PitEstimateRecord } from "@raceiq/shared/racing/live/strategy";
import type { RacePlan } from "@raceiq/shared/racing/strategy/race-plan";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { resolveAdherenceCheckpoints, buildStrategyAdherence } from "./strategy-adherence-model";
import { usePitEstimatePage, useStrategyStints } from "./stint-strategy";
import { keepLatest } from "./keep-latest";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts/messages";
import type { StrategyAdherenceModel, AdherencePoint, AdherenceReason, AdherenceResource, AdaptivePitWindow, ResolveAdherenceCheckpointsInput } from "@raceiq/race-strategy-core/contracts/strategy-adherence";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import { supportsRaceRefueling } from "@raceiq/race-strategy-core/contracts/race-rules";

type SemanticStatus = LiveTelemetryView["statusBySemanticId"][string];

function isFresh(status: SemanticStatus | undefined) {
  return !status || (status.resolution === "ok" && status.freshness === "fresh");
}

export function liveLapFraction(view: LiveTelemetryView | undefined): number | null {
  return isFresh(view?.statusBySemanticId["timing.lap-fraction"]) ? view?.timing.lapFraction ?? null : null;
}

function liveVirtualEnergy(view: LiveTelemetryView | undefined, gameId: GameId | null): number | null {
  if (gameId !== "lmu" || view?.unitsBySemanticId["fuel.virtual-energy"] !== "fraction") return null;
  const value = view.valuesBySemanticId["fuel.virtual-energy"];
  return typeof value === "number" && Number.isFinite(value) && isFresh(view.statusBySemanticId["fuel.virtual-energy"]) ? value : null;
}

const sharedCheckpoints = keepLatest(({ laps, lapOffset, ...input }: ResolveAdherenceCheckpointsInput & { lapOffset: number }) => resolveAdherenceCheckpoints({
  ...input,
  laps: laps.map(({ id, sessionId, lapNumber }) => ({ id, sessionId, lapNumber: lapNumber + lapOffset })),
}));
const sharedAdherence = keepLatest(buildStrategyAdherence);
const sharedThresholds = keepLatest(({ compounds, overrides, gameId }: {
  compounds: FourWheels<string | null>; overrides: Parameters<typeof getTireThresholds>[0]; gameId: GameId;
}) => compounds.map((compound) => getTireThresholds(overrides, gameId, compound ?? "default")) as FourWheels<TireThresholds>);

const NO_COMPOUNDS: FourWheels<null> = [null, null, null, null];
const NO_ESTIMATES: readonly PitEstimateRecord[] = [];
const NO_OVERRIDES = {};

function useAdherenceEvidence(plan: RacePlan | null, gameId: GameId | null, strategy: LiveStrategy | null) {
  const { displaySettings } = useSettings();
  const laps = useTelemetryStore((state) => state.sessionLaps);
  const sessionId = plan ? strategy?.sessionId ?? null : null;
  const driverKey = strategy?.driverKey ?? null;
  const stintId = strategy?.stintId ?? null;
  const stintsQuery = useStrategyStints(gameId, sessionId);
  const historyQuery = usePitEstimatePage(gameId, sessionId, driverKey, null, true);
  const currentStint = stintsQuery.data?.stints.find((stint) => stint.id === stintId &&
    stint.sessionId === sessionId && stint.driverKey === driverKey) ?? null;
  return {
    currentStint,
    thresholds: (planGameId: GameId) => sharedThresholds({ compounds: currentStint?.compounds ?? NO_COMPOUNDS, overrides: displaySettings.tireThresholdOverrides ?? NO_OVERRIDES, gameId: planGameId }),
    checkpoints: (shown: RacePlan) => sharedCheckpoints({
      plan: shown, sessionId, driverKey, stintId, laps,
      estimates: historyQuery.data?.estimates ?? NO_ESTIMATES,
      lapOffset: 1 - (getGame(shown.gameId).telemetry.lapNumberBase ?? 1),
    }),
    loading: stintsQuery.isLoading || historyQuery.isLoading,
    failed: stintsQuery.isError || historyQuery.isError,
    historyRecent: !!historyQuery.data?.nextCursor,
  };
}

interface StrategyAdherencePanelProps {
  plan: RacePlan;
  gameId: GameId;
  currentLap: number | null;
  view?: LiveTelemetryView;
  strategy: LiveStrategy | null;
  fuelRemaining: number | null;
  fuelUnit: "L" | "tankFraction";
  fuelCapacity: number | null;
  tireWear: FourWheels<number | null>;
  testId?: string;
  windowTestId?: string;
}

type StrategyAdherenceModelInput = Omit<StrategyAdherencePanelProps, "plan" | "gameId" | "testId" | "windowTestId"> & { plan: RacePlan | null; gameId: GameId | null };

/** The adherence model of the loaded plan; null without a plan. */
export function useStrategyAdherenceModel({ plan, gameId, currentLap, view, strategy, fuelRemaining, fuelUnit, fuelCapacity, tireWear }: StrategyAdherenceModelInput) {
  const { currentStint, thresholds, checkpoints, loading, failed, historyRecent } = useAdherenceEvidence(plan, gameId, strategy);
  const model = plan && gameId ? sharedAdherence({
    plan,
    currentLap,
    lapFraction: liveLapFraction(view),
    fuelRemaining,
    fuelUnit,
    fuelCapacity,
    tireWear,
    virtualEnergy: liveVirtualEnergy(view, gameId),
    strategy,
    currentStint,
    checkpoints: checkpoints(plan),
    thresholds: thresholds(gameId),
    evidenceLoading: loading,
    evidenceError: failed || strategy?.persistence === "error",
  }) : null;
  return { model, historyRecent, failed };
}

export function StrategyAdherencePanel(props: StrategyAdherencePanelProps) {
  const { model, historyRecent, failed } = useStrategyAdherenceModel(props);
  return model && <StrategyAdherence
    model={model}
    currentLap={model.currentPosition}
    currentFuelUnit={props.fuelUnit === "L" ? " L" : "%"}
    historyRecent={historyRecent}
    historyWarning={failed}
    usesFuel={supportsRaceRefueling(props.gameId)}
    testId={props.testId}
    windowTestId={props.windowTestId}
  />;
}

const wheels = ["FL", "FR", "RL", "RR"] as const;
const wheelColors = ["var(--status-info)", "var(--status-success)", "var(--status-warning)", "var(--status-danger)"] as const;
type Metric = { name: string; resource: AdherenceResource; unit: string; scale: number };
type PlotSeries = {
  points: readonly AdherencePoint[];
  color: string;
  dashed?: boolean;
  marker?: { shape: number; title: (point: AdherencePoint) => string };
};
type PlotGeometry = {
  minLap: number;
  maxLap: number;
  minValue: number;
  maxValue: number;
  x: (lap: number) => number;
  y: (value: number) => number;
};

function finitePoints(points: readonly AdherencePoint[]) {
  return points.filter((point) => Number.isFinite(point.lap) && Number.isFinite(point.value));
}

function path(points: readonly AdherencePoint[], x: (lap: number) => number, y: (value: number) => number) {
  let result = "";
  for (const point of points) result += `${result && !point.breakBefore ? "L" : "M"}${x(point.lap).toFixed(2)},${y(point.value).toFixed(2)} `;
  return result.trim();
}

function plotGeometry(series: readonly (readonly AdherencePoint[])[], stopLaps: readonly number[], window: AdaptivePitWindow, currentLap: number | null): PlotGeometry {
  const points = series.flat();
  const laps: number[] = points.map((point) => point.lap);
  for (const lap of [...stopLaps, window.earliestLap, window.latestLap, currentLap]) {
    if (lap != null && Number.isFinite(lap)) laps.push(lap);
  }
  const minLap = laps.length > 0 ? Math.min(...laps) : 0;
  const maxLap = Math.max(minLap + 1, ...laps);
  const values = points.map((point) => point.value);
  const minValue = Math.min(0, ...values);
  const maxValue = Math.max(1, ...values);
  const range = maxValue - minValue || 1;
  return {
    minLap,
    maxLap,
    minValue,
    maxValue,
    x: (lap) => Math.max(0, Math.min(100, ((lap - minLap) / (maxLap - minLap)) * 100)),
    y: (value) => Math.max(0, Math.min(100, ((maxValue - value) / range) * 100)),
  };
}

function PlotBody({ series, currentLap, stopLaps, window, unit, ariaLabel, m }: {
  series: readonly PlotSeries[];
  currentLap: number | null;
  stopLaps: readonly number[];
  window: AdaptivePitWindow;
  unit: string;
  ariaLabel: string;
  m: RaceStrategyMessages;
}) {
  const geometry = plotGeometry(series.map((line) => line.points), stopLaps, window, currentLap);
  const windowStart = window.earliestLap == null ? null : geometry.x(window.earliestLap);
  const windowEnd = window.latestLap == null ? null : geometry.x(window.latestLap);
  const currentValid = currentLap != null && Number.isFinite(currentLap);
  return <div className="mt-1 flex min-w-0 items-start gap-1.5">
    <div className="flex h-20 w-9 shrink-0 flex-col justify-between py-0.5 text-right font-mono text-[10px] leading-none text-app-text-muted" aria-hidden="true">
      <span>{geometry.maxValue.toFixed(1)}{unit}</span>
      <span>{geometry.minValue.toFixed(1)}{unit}</span>
    </div>
    <div className="min-w-0 flex-1">
      <div className="relative h-20">
        <svg className="absolute inset-0 size-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={ariaLabel}>
          {windowStart != null && windowEnd != null && windowEnd >= windowStart && <rect x={windowStart} y="0" width={Math.max(0, windowEnd - windowStart)} height="100" fill="var(--status-warning)" opacity="0.12" />}
          {stopLaps.map((lap) => <line key={lap} x1={geometry.x(lap)} y1="0" x2={geometry.x(lap)} y2="100" stroke="var(--app-text-dim)" strokeWidth="1" strokeDasharray="2 3" vectorEffect="non-scaling-stroke" />)}
          {currentValid && <line x1={geometry.x(currentLap)} y1="0" x2={geometry.x(currentLap)} y2="100" stroke="var(--app-text)" strokeWidth="1.25" vectorEffect="non-scaling-stroke" />}
          {series.map((line, index) => {
            const d = path(line.points, geometry.x, geometry.y);
            return d ? <path key={index} d={d} fill="none" stroke={line.color} strokeWidth={line.dashed ? 1.5 : 2.25} strokeDasharray={line.dashed ? "4 3" : undefined} vectorEffect="non-scaling-stroke" /> : null;
          })}
          <line x1="0" y1="100" x2="100" y2="100" stroke="var(--app-border)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
        </svg>
        {series.map((line, index) => line.marker ? line.points.map((point, pointIndex) => {
          const shape = line.marker!.shape;
          const style = shape === 0 ? { borderRadius: "9999px" } : shape === 1 ? { borderRadius: "1px" } : shape === 2
            ? { clipPath: "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)" }
            : { clipPath: "polygon(50% 0, 100% 100%, 0 100%)" };
          return <span key={`${index}-${point.lap}-${pointIndex}`} title={line.marker!.title(point)} className="absolute block size-1.5 -translate-x-1/2 -translate-y-1/2" style={{ left: `${geometry.x(point.lap)}%`, top: `${geometry.y(point.value)}%`, backgroundColor: line.color, ...style }} />;
        }) : null)}
      </div>
      <div className="mt-1 flex items-center justify-between gap-2 font-mono text-[10px] leading-none text-app-text-muted">
        <span>{geometry.minLap.toFixed(0)}</span>
        <span className="truncate text-center">{stopLaps.length > 0 ? m.race_adherence_lap({ lap: stopLaps[0] }) : ""}</span>
        <span className="truncate text-right">{currentValid ? `${m.race_adherence_current()} ${m.race_adherence_lap({ lap: currentLap })}` : ""}</span>
        <span>{geometry.maxLap.toFixed(0)}</span>
      </div>
    </div>
  </div>;
}

function resourceStateText(resource: AdherenceResource, m: RaceStrategyMessages) {
  return resource.state === "within" ? m.race_adherence_within() : resource.state === "over" ? m.race_adherence_over() : m.race_adherence_unknown();
}

function resourceStateClass(resource: AdherenceResource) {
  return resource.state === "over" ? "text-status-danger" : resource.state === "within" ? "text-status-success" : "text-app-text-muted";
}

function FuelPlot({ metric, currentLap, stopLaps, window }: { metric: Metric; currentLap: number | null; stopLaps: readonly number[]; window: AdaptivePitWindow }) {
  const actual = finitePoints(metric.resource.actual).slice(-40).map((point) => ({ ...point, value: point.value * metric.scale }));
  const reference = finitePoints(metric.resource.reference).slice(-40).map((point) => ({ ...point, value: point.value * metric.scale }));
  const latestActual = actual[actual.length - 1];
  const stateLabel = resourceStateText(metric.resource, m);
  return <figure className="min-w-0" aria-label={`${metric.name}: ${stateLabel}`} data-testid="adherence-plot-fuel">
    <figcaption className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs">
      <span className="font-semibold text-app-text">{metric.name}</span>
      <span className="text-app-text-muted">{latestActual ? `${m.race_adherence_actual()} ${latestActual.value.toFixed(1)}${metric.unit}` : "—"}</span>
      <span className={resourceStateClass(metric.resource)}>{stateLabel}</span>
    </figcaption>
    <PlotBody
      series={[
        ...(reference.length > 0 ? [{ points: reference, color: "var(--app-text-muted)", dashed: true }] : []),
        ...(actual.length > 0 ? [{
          points: actual,
          color: metric.resource.state === "over" ? "var(--status-danger)" : "var(--status-info)",
          marker: { shape: 0, title: (point: AdherencePoint) => `${m.race_adherence_lap({ lap: point.lap })}: ${point.value.toFixed(1)}${metric.unit}` },
        }] : []),
      ]}
      currentLap={currentLap}
      stopLaps={stopLaps}
      window={window}
      unit={metric.unit}
      m={m}
      ariaLabel={`${m.race_adherence_actual()} ${metric.name}; ${m.race_adherence_planned()} ${metric.name}`}
    />
  </figure>;
}

function TireResourceSummary({ metric, index }: { metric: Metric; index: number }) {
  const actual = finitePoints(metric.resource.actual);
  const latest = actual[actual.length - 1];
  const stateLabel = resourceStateText(metric.resource, m);
  return <figure className="min-w-0 rounded-md border border-app-border/70 bg-app-surface-alt/40 px-2 py-1.5" aria-label={`${metric.name}: ${stateLabel}`} data-testid={`adherence-plot-tire-${wheels[index].toLowerCase()}`}>
    <figcaption className="flex min-w-0 items-baseline justify-between gap-x-2 text-xs">
      <span className="inline-flex items-center gap-1 font-semibold text-app-text">
        <span aria-hidden="true" className="size-2 shrink-0 rounded-sm" style={{ backgroundColor: wheelColors[index] }} />
        {wheels[index]}
      </span>
      <span className={resourceStateClass(metric.resource)}>{stateLabel}</span>
    </figcaption>
    <p className="mt-0.5 font-mono text-xs tabular-nums text-app-text-muted">{latest ? `${m.race_adherence_actual()} ${(latest.value * 100).toFixed(1)}%` : "—"}</p>
  </figure>;
}

function TirePlot({ metrics, currentLap, stopLaps, window }: { metrics: readonly Metric[]; currentLap: number | null; stopLaps: readonly number[]; window: AdaptivePitWindow }) {
  const series: PlotSeries[] = [];
  metrics.forEach((metric, index) => {
    const actual = finitePoints(metric.resource.actual).slice(-40).map((point) => ({ ...point, value: point.value * 100 }));
    const reference = finitePoints(metric.resource.reference).slice(-40).map((point) => ({ ...point, value: point.value * 100 }));
    if (reference.length > 0) series.push({ points: reference, color: wheelColors[index], dashed: true });
    if (actual.length > 0) series.push({
      points: actual,
      color: wheelColors[index],
      marker: { shape: index, title: (point: AdherencePoint) => `${wheels[index]} · ${m.race_adherence_lap({ lap: point.lap })}: ${point.value.toFixed(1)}%` },
    });
  });
  return <figure className="min-w-0" aria-label={`${m.race_adherence_tires()}: FL, FR, RL, RR; ${m.race_adherence_actual()}; ${m.race_adherence_planned()}`} data-testid="adherence-plot-tires">
    <figcaption className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-app-text-muted">
      <span className="font-semibold text-app-text">{m.race_adherence_tires()} · %</span>
      {wheels.map((wheel, index) => <span key={wheel} className="inline-flex items-center gap-1">
        <svg aria-hidden="true" className="size-3 shrink-0" viewBox="0 0 12 12">
          <circle cx="6" cy="6" r="4" fill={wheelColors[index]} />
        </svg>
        {wheel}
      </span>)}
    </figcaption>
    <PlotBody
      series={series}
      currentLap={currentLap}
      stopLaps={stopLaps}
      window={window}
      unit="%"
      m={m}
      ariaLabel={`${m.race_adherence_actual()} ${m.race_adherence_tires()}; ${m.race_adherence_planned()} FL, FR, RL, RR`}
    />
  </figure>;
}

export function reasonText(reason: AdherenceReason | null, m: RaceStrategyMessages) {
  if (!reason) return null;
  const labels = { evidence: m.race_adherence_reason_evidence(), position: m.race_adherence_reason_position(), settings: m.race_adherence_reason_settings(), capacity: m.race_adherence_reason_capacity(), compound: m.race_adherence_reason_compound(), energy: m.race_adherence_reason_energy(), history: m.race_adherence_reason_history(), infeasible: m.race_adherence_reason_infeasible() };
  return labels[reason];
}

export function windowText(window: AdaptivePitWindow, m: RaceStrategyMessages) {
  switch (window.state) {
    case "upcoming": return window.earliestLap != null && window.latestLap != null ? m.race_adherence_window_upcoming({ first: window.earliestLap, last: window.latestLap }) : m.race_adherence_window_unknown();
    case "open": return window.latestLap != null ? m.race_adherence_window_open({ last: window.latestLap }) : m.race_adherence_window_unknown();
    case "overdue": return m.race_adherence_window_overdue();
    case "finish": return m.race_adherence_window_finish();
    default: return m.race_adherence_window_unknown();
  }
}

export function adherenceStateText(state: StrategyAdherenceModel["state"], m: RaceStrategyMessages) {
  if (state === "within") return m.race_adherence_within();
  return state === "over" ? m.race_adherence_over() : m.race_adherence_unknown();
}

export function adherenceStateClass(state: StrategyAdherenceModel["state"]) {
  if (state === "within") return "text-status-success";
  return state === "over" ? "text-status-danger" : "text-app-text-muted";
}

export type TirePace = "fast" | "room" | "neutral";

export function tirePace(resource: AdherenceResource | undefined): TirePace {
  if (!resource) return "neutral";
  if (resource.state === "over") return "fast";
  return resource.state === "within" ? "room" : "neutral";
}

function AdherenceLegend({ m }: { m: RaceStrategyMessages }) {
  return <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-app-text-muted">
    <span className="inline-flex items-center gap-1"><i aria-hidden="true" className="w-3 border-t-2 border-solid border-status-info" />{m.race_adherence_actual()}</span>
    <span className="inline-flex items-center gap-1"><i aria-hidden="true" className="w-3 border-t-2 border-dashed border-app-text-muted" />{m.race_adherence_planned()}</span>
    <span className="inline-flex items-center gap-1"><i aria-hidden="true" className="h-2 border-l border-app-text" />{m.race_adherence_current()}</span>
    <span className="inline-flex items-center gap-1"><i aria-hidden="true" className="h-2 border-l border-dotted border-app-text-dim" />{m.race_adherence_saved_plan()}</span>
  </div>;
}

function WindowSummary({ model, m, assumption, compact = false, testId = "strategy-adherence-window" }: {
  model: StrategyAdherenceModel; m: RaceStrategyMessages; assumption: string; compact?: boolean; testId?: string;
}) {
  const { window } = model;
  const reason = reasonText(window.reason, m);
  const active = window.state === "upcoming" || window.state === "open" || window.state === "overdue";
  return <div data-testid={testId} data-window-state={window.state} data-earliest-lap={window.earliestLap ?? ""} data-latest-lap={window.latestLap ?? ""} className={compact ? "space-y-0.5 py-1.5" : "space-y-0.5 border-y border-app-border py-2"}>
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
      <p className="text-sm font-semibold text-app-text">{windowText(window, m)}</p>
      {window.stopsRemaining != null && <p className="text-xs text-app-text-muted">{m.race_adherence_stops({ count: window.stopsRemaining })}</p>}
    </div>
    {window.basis === "plan" && <p className="text-xs text-status-warning">{m.race_adherence_provisional()}</p>}
    {!compact && active && <p className="text-xs text-app-text-muted">{assumption}</p>}
    {reason && <p className="text-xs text-app-text-muted">{reason}</p>}
    {!compact && model.currentPosition != null && <p className="text-xs text-app-text-muted">{m.race_adherence_current()}: {m.race_adherence_lap({ lap: model.currentPosition })}</p>}
  </div>;
}

export function StrategyAdherence({ model, currentLap, currentFuelUnit, historyRecent, historyWarning, usesFuel, compact = false, testId = "strategy-adherence", windowTestId = "strategy-adherence-window", remainingStopLaps }: {
  model: StrategyAdherenceModel; currentLap: number | null; currentFuelUnit: string; historyRecent: boolean; historyWarning: boolean; usesFuel: boolean;
  compact?: boolean; testId?: string; windowTestId?: string; remainingStopLaps?: readonly number[];
}) {
  const titleId = useId();
  const nextPlannedStop = remainingStopLaps ? remainingStopLaps[0] ?? null : model.plannedStopLaps.find((lap) => model.currentPosition == null || lap >= model.currentPosition);
  const stopLaps = remainingStopLaps ?? (nextPlannedStop == null ? [] : [nextPlannedStop]);
  const fuelMetric: Metric = { name: m.race_adherence_fuel(), resource: model.fuel, unit: currentFuelUnit, scale: currentFuelUnit === "%" ? 100 : 1 };
  const tireMetrics = model.tires.map((resource, index) => ({ name: `${m.race_adherence_tires()} ${wheels[index]}`, resource, unit: "%", scale: 100 }));
  const hasFuelSeries = usesFuel && (finitePoints(fuelMetric.resource.actual).length > 0 || finitePoints(fuelMetric.resource.reference).length > 0);
  const hasTireSeries = tireMetrics.some((metric) => finitePoints(metric.resource.actual).length > 0 || finitePoints(metric.resource.reference).length > 0);
  const hasEvidence = hasFuelSeries || hasTireSeries;
  const assumption = usesFuel ? m.race_adherence_assumption() : m.race_plan_fresh_tires();
  return <section data-testid={testId} data-adherence-state={model.state} className={compact ? "min-w-0 space-y-1.5 border-t border-app-border pt-2" : "min-w-0 space-y-2.5 border-t border-app-border pt-3"} aria-labelledby={titleId}>
    <header className="flex flex-wrap items-baseline justify-between gap-2">
      <h4 id={titleId} className="text-xs font-semibold uppercase tracking-wide text-app-text-muted">{m.race_adherence_title()}</h4>
      <span role="status" className={`text-xs font-semibold ${adherenceStateClass(model.state)}`}>{adherenceStateText(model.state, m)}</span>
    </header>
    <WindowSummary model={model} m={m} assumption={assumption} compact={compact} testId={windowTestId} />
    {historyWarning && <p role="alert" className="text-xs text-status-warning">{m.race_adherence_reason_history()}</p>}
    {!compact && historyRecent && <p className="text-xs text-app-text-muted">{m.race_adherence_recent()}</p>}
    {compact ? null : hasEvidence ? <>
      <AdherenceLegend m={m} />
      <div className="min-w-0 space-y-3">
        {hasFuelSeries && <FuelPlot metric={fuelMetric} currentLap={currentLap} stopLaps={stopLaps} window={model.window} />}
        <div role="group" aria-label={m.race_adherence_tires()} className="grid min-w-0 grid-cols-2 gap-1.5 sm:grid-cols-4">
          {tireMetrics.map((metric, index) => <TireResourceSummary key={wheels[index]} metric={metric} index={index} />)}
        </div>
        {hasTireSeries && <TirePlot metrics={tireMetrics} currentLap={currentLap} stopLaps={stopLaps} window={model.window} />}
      </div>
    </> : <p role="status" className="text-xs text-app-text-muted">{reasonText(model.window.reason, m) ?? adherenceStateText(model.state, m)}</p>}
  </section>;
}
