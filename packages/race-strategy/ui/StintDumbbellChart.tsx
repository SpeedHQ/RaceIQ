import { useMemo } from "react";
import type { MetricRate, StrategyLapMetric, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { useRaceStrategyHost } from "./host";
import { Disclosure } from "./Disclosure";
import { compoundLabel, setupText, useStrategyFormat } from "./strategy-format";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";

const wheels = ["FL", "FR", "RL", "RR"] as const;
export type ThermalPopulation = "hot" | "cold";
export type StintMetric = "fuel" | number;
type Point = { lap: StrategyLapMetric; value: number; unit: string; compound: string | null; stint: StintSummary };
type Group = { key: string; label: string; context: string; points: Point[] };
export type StintContextLabels = { game: string; car(id: string): string; track(id: string): string };

/** Nearest-rank percentile; matches the server's persisted stint statistics. */
export function nearestRankPercentile(values: readonly number[], fraction: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1))]!;
}

export function knownCompoundLabel(compound: string | null, m: RaceStrategyMessages): string | null {
  return compound == null || compound.trim() === "" ? null : compoundLabel(compound, m);
}

export function sampleLapsText(count: number, m: RaceStrategyMessages) {
  return count === 1 ? m.strategy_sample_lap_one() : m.strategy_sample_laps({ count });
}

function metricContext(stint: StintSummary, metric: StintMetric, unit: string) {
  const semantic = metric === "fuel" ? stint.compatibility.fuelSemanticVersion : stint.compatibility.tireSemanticVersions[metric];
  const compound = metric === "fuel" ? "" : stint.compounds[metric] ?? "unknown";
  return [stint.gameId, stint.trackId, stint.carId, stint.driverKey, unit, semantic ?? `unknown:${stint.id}`, stint.compatibility.setupKey ?? "unknown", stint.gameId === "fm-2023" ? stint.pi ?? `unknown:${stint.id}` : "not-required", compound].join("|");
}

function inPopulation(lap: StrategyLapMetric, population: ThermalPopulation) {
  return population === "cold" ? lap.thermalState === "cold" : lap.thermalState !== "cold";
}

function matchesCompound(metric: StintMetric, compound: string | null, selectedCompound: string) {
  if (metric === "fuel" || selectedCompound === "all") return true;
  return selectedCompound === "unknown" ? compound == null : compound === selectedCompound;
}

function unitText(unit: string, m: RaceStrategyMessages) {
  return unit === "L/lap" ? m.strategy_rate_litres({ value: "" }).trim() : m.strategy_rate_points({ value: "" }).trim();
}

function groupContext(stint: StintSummary, lap: StrategyLapMetric, metric: StintMetric, compound: string | null, names: StintContextLabels, m: RaceStrategyMessages) {
  const semantic = metric === "fuel" ? stint.compatibility.fuelSemanticVersion : stint.compatibility.tireSemanticVersions[metric];
  const unknown = m.strategy_unknown();
  const forza = stint.gameId === "fm-2023";
  return [
    `${m.analyse_game_label()}: ${names.game}`, `${m.analyse_track_label()}: ${names.track(stint.trackId)}`, `${m.analyse_car_label()}: ${names.car(stint.carId)}`,
    m.strategy_driver({ driver: lap.driverKey === "local-player" ? m.strategy_local_player() : lap.driverKey }),
    `${m.strategy_setup()}: ${setupText(stint.compatibility.setupKey, m)}`,
    ...(forza ? [`${m.cars_pi()}: ${stint.pi ?? unknown}`] : []),
    ...(semantic == null ? [`${metric === "fuel" ? m.strategy_fuel_semantics() : m.strategy_tire_semantics()}: ${unknown}`] : []),
    ...(metric === "fuel" ? [] : [[wheels[metric], knownCompoundLabel(compound, m)].filter(Boolean).join(" ")]),
    ...(semantic == null || forza && stint.pi == null ? [m.strategy_stint({ ordinal: stint.ordinal })] : []),
  ].join(" · ");
}

function newGroup(key: string, stint: StintSummary, lap: StrategyLapMetric, metric: StintMetric, compound: string | null, unit: string, label: string, names: StintContextLabels, m: RaceStrategyMessages): Group {
  const semantic = metric === "fuel" ? stint.compatibility.fuelSemanticVersion : stint.compatibility.tireSemanticVersions[metric];
  const known = metric === "fuel" ? null : knownCompoundLabel(compound, m);
  const compoundText = known ? ` · ${known}` : "";
  const stintText = semantic == null ? ` · ${m.strategy_stint({ ordinal: stint.ordinal })}` : "";
  return { key, label: `${label}${compoundText}${stintText} · ${unitText(unit, m)}`, context: groupContext(stint, lap, metric, compound, names, m), points: [] };
}

function groupPoints(stints: StintSummary[], laps: StrategyLapMetric[], metric: StintMetric, population: ThermalPopulation, selectedCompound: string, label: string, names: StintContextLabels, m: RaceStrategyMessages): Group[] {
  const byContext = new Map<string, Group>();
  const stintById = new Map(stints.map((stint) => [stint.id, stint]));
  for (const lap of laps) {
    const stint = stintById.get(lap.stintId);
    if (!inPopulation(lap, population) || !stint) continue;
    const measurement = metric === "fuel" ? lap.fuel : lap.tires[metric]!;
    const compound = metric === "fuel" ? null : lap.tires[metric]!.compound;
    if (!matchesCompound(metric, compound, selectedCompound)) continue;
    const key = metricContext(stint, metric, measurement.unit);
    const group = byContext.get(key) ?? newGroup(key, stint, lap, metric, compound, measurement.unit, label, names, m);
    byContext.set(key, group);
    if (measurement.value != null && Number.isFinite(measurement.value)) group.points.push({ lap, value: measurement.value, unit: measurement.unit, compound, stint });
  }
  return [...byContext.values()];
}

export function StintDumbbellChart({ stints, laps, metric, population, selectedCompound, showP50, showP95, focusedLapId, onFocusLap, names }: {
  stints: StintSummary[];
  laps: StrategyLapMetric[];
  metric: StintMetric;
  population: ThermalPopulation;
  selectedCompound: string;
  showP50: boolean;
  showP95: boolean;
  focusedLapId: number | null;
  onFocusLap: (id: number | null) => void;
  names: StintContextLabels;
}) {
  const { m } = useRaceStrategyHost();
  const label = metric === "fuel" ? m.strategy_fuel_rate() : wheels[metric]!;
  const groups = useMemo(() => groupPoints(stints, laps, metric, population, selectedCompound, label, names, m), [stints, laps, metric, population, selectedCompound, m, label, names]);

  return <section role="group" aria-label={label} className="min-w-0 space-y-3">
    <h3 className="text-sm font-semibold text-app-text">{label}</h3>
    {groups.length === 0 && <p role="status" className="rounded border border-app-border/60 p-5 text-center text-sm text-app-text-muted">{m.strategy_unavailable()}</p>}
    {groups.map((group) => <ScatterContextChart key={group.key} group={group} metricLabel={label} metric={metric} showP50={showP50} showP95={showP95} focusedLapId={focusedLapId} onFocusLap={onFocusLap} />)}
  </section>;
}

const plotWidth = 560;
const plotLeft = 100, plotRight = 14, plotTop = 14, plotBottom = 40;

interface ScatterScale { height: number; xMin: number; xMax: number; yMax: number; x(value: number): number; y(value: number): number }

function scatterScale(points: readonly Point[]): ScatterScale {
  const values = points.map((point) => point.value);
  const lapNumbers = points.map((point) => point.lap.lapNumber);
  const minLap = Math.min(...lapNumbers);
  const maxLap = Math.max(...lapNumbers);
  const single = minLap === maxLap;
  const xMin = single ? minLap - 0.5 : minLap;
  const xMax = single ? maxLap + 0.5 : maxLap;
  const maxValue = Math.max(...values, 0);
  const paddedMax = maxValue * 1.1;
  const yMax = maxValue > 0 ? Number.isFinite(paddedMax) ? paddedMax : maxValue : 1;
  const height = Math.max(220, 76 + 30 * Math.min(points.length, 20));
  return {
    height, xMin, xMax, yMax,
    x: (value) => plotLeft + (value - xMin) / (xMax - xMin) * (plotWidth - plotLeft - plotRight),
    y: (value) => height - plotBottom - value / yMax * (height - plotTop - plotBottom),
  };
}

function ScatterPoint({ point, metric, metricLabel, scale, focused, rateBase, onFocusLap }: {
  point: Point; metric: StintMetric; metricLabel: string; scale: ScatterScale; focused: boolean; rateBase: MetricRate; onFocusLap: (id: number | null) => void;
}) {
  const { m } = useRaceStrategyHost();
  const { strategyRateText, strategyReasonText } = useStrategyFormat();
  const value = metric === "fuel" ? point.lap.fuel : point.lap.tires[metric]!;
  const valueText = strategyRateText({ ...rateBase, unit: value.unit, value: point.value } as MetricRate);
  const lapText = m.strategy_lap_number({ lap: point.lap.lapNumber });
  const focus = () => onFocusLap(point.lap.lapId);
  const cx = scale.x(point.lap.lapNumber), cy = scale.y(point.value);
  const compoundText = point.compound ? compoundLabel(point.compound, m) : null;
  return <g><circle data-lap-id={point.lap.lapId} data-lap-number={point.lap.lapNumber} data-value={point.value} tabIndex={0} role="button" aria-pressed={focused} aria-label={`${lapText} · ${metricLabel} ${valueText}${compoundText ? ` · ${compoundText}` : ""}`} cx={cx} cy={cy} r="12" fill="transparent" stroke="transparent" onClick={focus} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); focus(); } }} onFocus={focus} onPointerEnter={focus}><title>{`${lapText} · ${valueText} · ${compoundText ?? strategyReasonText(value.unavailableReason)}`}</title></circle><circle cx={cx} cy={cy} r={focused ? 7 : 4.5} pointerEvents="none" fill={focused ? "var(--app-accent)" : "var(--app-text-muted)"} stroke={focused ? "var(--app-text)" : "var(--app-accent)"} strokeWidth={focused ? 2 : 1}/></g>;
}

function percentileText(show: boolean, label: string, value: number | null, rate: (value: number) => string, m: RaceStrategyMessages) {
  if (!show) return "";
  return `${label} ${value == null ? m.strategy_unavailable() : rate(value)}`;
}

function EmptyScatter({ group, m }: { group: Group; m: RaceStrategyMessages }) {
  return <div role="group" aria-label={group.label}><h4 className="break-words text-xs text-app-text-muted">{group.label}</h4><Disclosure className="text-xs text-app-text-muted" summary={m.strategy_stint_details()}><p className="mt-1 break-words">{group.context}</p></Disclosure><p role="status" className="p-5 text-center text-sm text-app-text-muted">{m.strategy_unavailable()}</p></div>;
}

function ScatterContextChart({ group, metricLabel, metric, showP50, showP95, focusedLapId, onFocusLap }: {
  group: Group;
  metricLabel: string;
  metric: StintMetric;
  showP50: boolean;
  showP95: boolean;
  focusedLapId: number | null;
  onFocusLap: (id: number | null) => void;
}) {
  const { m } = useRaceStrategyHost();
  const { strategyRateText } = useStrategyFormat();
  const points = group.points;
  const first = points[0];
  if (!first) return <EmptyScatter group={group} m={m} />;
  const values = points.map((point) => point.value);
  const p50 = nearestRankPercentile(values, 0.5);
  const p95 = nearestRankPercentile(values, 0.95);
  const scale = scatterScale(points);
  const { height, xMin, xMax, yMax, x, y } = scale;
  const width = plotWidth;
  const left = plotLeft, right = plotRight, top = plotTop, bottom = plotBottom;
  const unit = unitText(first.unit, m);
  const rate = (value: number) => strategyRateText({ ...first.stint.fuel, unit: first.unit, value } as MetricRate);
  const ticks = [xMin, xMin + (xMax - xMin) / 2, xMax];
  return <div role="group" aria-label={group.label} className="min-w-0 space-y-1.5">
    <h4 className="break-words text-xs text-app-text-muted">{group.label}</h4>
    <Disclosure className="text-xs text-app-text-muted" summary={m.strategy_stint_details()}><p className="mt-1 break-words">{group.context}</p></Disclosure>
    <div className="min-w-0 overflow-x-auto rounded border border-app-border/60" role="region" aria-label={group.label} tabIndex={0}>
    <svg data-testid="stint-lap-scatter-plot" data-context={group.key} data-point-count={points.length} role="group" aria-label={`${metricLabel} · ${group.label}`} viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="block h-auto w-full min-w-[560px] rounded focus-visible:outline-2">
      <text x={width / 2} y={height - 5} textAnchor="middle" className="fill-app-text-muted" fontSize="11">{m.strategy_lap_axis()}</text>
      <text x="12" y={height / 2} transform={`rotate(-90 12 ${height / 2})`} textAnchor="middle" className="fill-app-text-muted" fontSize="11">{unit}</text>
      {[0, 0.5, 1].map((fraction) => <g key={fraction}><line x1={left} x2={width - right} y1={top + fraction * (height - top - bottom)} y2={top + fraction * (height - top - bottom)} stroke="var(--app-border)" strokeOpacity=".5"/><text x={left - 6} y={top + fraction * (height - top - bottom) + 4} textAnchor="end" className="fill-app-text-muted" fontSize="11">{rate(yMax * (1 - fraction))}</text></g>)}
      {ticks.map((tick) => <text key={tick} x={x(tick)} y={height - bottom + 16} textAnchor="middle" className="fill-app-text-muted" fontSize="11">{Number.isInteger(tick) ? tick : tick.toFixed(1)}</text>)}
      {showP50 && p50 != null && <line data-testid="stint-p50-overlay" x1={left} x2={width - right} y1={y(p50)} y2={y(p50)} stroke="var(--app-accent)" strokeWidth="2" strokeDasharray="5 4"><title>{m.strategy_percentile_p50()} {rate(p50)}</title></line>}
      {showP95 && p95 != null && <line data-testid="stint-p95-overlay" x1={left} x2={width - right} y1={y(p95)} y2={y(p95)} stroke="var(--app-text-muted)" strokeWidth="2" strokeDasharray="2 4"><title>{m.strategy_percentile_p95()} {rate(p95)}</title></line>}
      {points.map((point) => <ScatterPoint key={point.lap.lapId} point={point} metric={metric} metricLabel={metricLabel} scale={scale} focused={point.lap.lapId === focusedLapId} rateBase={first.stint.fuel} onFocusLap={onFocusLap} />)}
    </svg>
    </div>
    <p className="text-[11px] text-app-text-muted">{percentileText(showP50, m.strategy_percentile_p50(), p50, rate, m)}{showP50 && showP95 ? " · " : ""}{percentileText(showP95, m.strategy_percentile_p95(), p95, rate, m)}</p>
  </div>;
}
