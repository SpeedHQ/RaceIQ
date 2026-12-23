import { type PointerEvent, useLayoutEffect, useMemo, useState } from "react";
import type { MetricRate, StrategyLapMetric, StintSummary } from "@raceiq/shared/racing/live/strategy";
import { useRaceStrategyHost } from "./host";
import { compoundLabel, useStrategyFormat } from "./strategy-format";
import type { RaceStrategyMessages } from "@raceiq/race-strategy-core/contracts";

export const wheels = ["FL", "FR", "RL", "RR"] as const;
export type ThermalPopulation = "hot" | "cold";
type StintMetric = "fuel" | number;
type RateUnit = StrategyLapMetric["fuel"]["unit"] | StrategyLapMetric["tires"][number]["unit"];
type Point = { lap: StrategyLapMetric; position: number; value: number; compound: string | null };
type Series = { stint: StintSummary; points: Point[]; p50: number | null; p95: number | null };
type Plot = { unit: RateUnit; series: Series[] };
type Domain = { min: number; max: number };
type Band = { stint: StintSummary; start: number; end: number };
/** Laps in driving order. Lap numbers restart after some pit visits, so position rather than lap number places a lap. */
type LapAxis = { laps: StrategyLapMetric[]; bands: Band[] };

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

export function hasTireLapData(laps: StrategyLapMetric[]) {
  return laps.some((lap) => lap.tires.some((tire) => tire.value != null));
}

function inPopulation(lap: StrategyLapMetric, population: ThermalPopulation) {
  return population === "cold" ? lap.thermalState === "cold" : lap.thermalState !== "cold";
}

export function matchesCompound(compound: string | null, selectedCompound: string) {
  if (selectedCompound === "all") return true;
  return selectedCompound === "unknown" ? compound == null : compound === selectedCompound;
}

function buildAxis(stints: StintSummary[], laps: StrategyLapMetric[]): LapAxis {
  const ordered: StrategyLapMetric[] = [];
  const bands: Band[] = [];
  for (const stint of [...stints].sort((a, b) => a.ordinal - b.ordinal)) {
    const own = laps.filter((lap) => lap.stintId === stint.id).sort((a, b) => a.lapNumber - b.lapNumber);
    if (own.length === 0) continue;
    bands.push({ stint, start: ordered.length, end: ordered.length + own.length - 1 });
    ordered.push(...own);
  }
  return { laps: ordered, bands };
}

/** Percentiles stay per stint, so laps from different drivers, setups or compounds are never pooled. */
function plottedSample(lap: StrategyLapMetric, metric: StintMetric, population: ThermalPopulation, selectedCompound: string) {
  const tire = metric === "fuel" ? null : lap.tires[metric]!;
  if (!inPopulation(lap, population) || tire && !matchesCompound(tire.compound, selectedCompound)) return null;
  const { value, unit } = tire ?? lap.fuel;
  if (value == null || !Number.isFinite(value)) return null;
  return { value, unit, compound: tire?.compound ?? null };
}

function buildPlots({ laps, bands }: LapAxis, metric: StintMetric, population: ThermalPopulation, selectedCompound: string): Plot[] {
  const plots = new Map<RateUnit, Plot>();
  for (const { stint, start, end } of bands) {
    const pointsByUnit = new Map<RateUnit, Point[]>();
    for (let position = start; position <= end; position++) {
      const lap = laps[position]!;
      const sample = plottedSample(lap, metric, population, selectedCompound);
      if (!sample) continue;
      const points = pointsByUnit.get(sample.unit) ?? [];
      points.push({ lap, position, value: sample.value, compound: sample.compound });
      pointsByUnit.set(sample.unit, points);
    }
    for (const [unit, points] of pointsByUnit) {
      const values = points.map((point) => point.value);
      const plot = plots.get(unit) ?? { unit, series: [] };
      plot.series.push({ stint, points, p50: nearestRankPercentile(values, 0.5), p95: nearestRankPercentile(values, 0.95) });
      plots.set(unit, plot);
    }
  }
  return [...plots.values()];
}

function valueDomain(plots: Plot[]): Domain {
  const values = plots.flatMap((plot) => plot.series.flatMap((series) => series.points.map((point) => point.value)));
  if (values.length === 0) return { min: 0, max: 1 };
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = Math.max((max - min) * 0.2, max * 0.1) || 0.01;
  return { min: Math.max(0, min - pad), max: max + pad };
}

function useElementSize() {
  const [element, ref] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { ref, ...size };
}

type ChartSettings = { axis: LapAxis; showP50: boolean; showP95: boolean; focusedLapId: number | null; onFocusLap(id: number | null): void };

export function StintCharts({ stints, laps, hasFuel, population, selectedCompound, showP50, showP95, focusedLapId, onFocusLap }: {
  stints: StintSummary[]; laps: StrategyLapMetric[]; hasFuel: boolean; population: ThermalPopulation; selectedCompound: string; showP50: boolean; showP95: boolean; focusedLapId: number | null; onFocusLap(id: number | null): void;
}) {
  const { m } = useRaceStrategyHost();
  const hasTires = hasTireLapData(laps);
  const axis = useMemo(() => buildAxis(stints, laps), [stints, laps]);
  const { fuel, tires, tireDomain } = useMemo(() => {
    const tirePlots = wheels.map((_, index) => buildPlots(axis, index, population, selectedCompound));
    return { fuel: buildPlots(axis, "fuel", population, selectedCompound), tires: tirePlots, tireDomain: valueDomain(tirePlots.flat()) };
  }, [axis, population, selectedCompound]);
  const settings = { axis, showP50, showP95, focusedLapId, onFocusLap };
  return <>
    {(hasFuel || hasTires) && <div className={`grid min-w-0 grid-cols-1 gap-px bg-app-border ${hasFuel && hasTires ? "@4xl/stints:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)]" : ""}`}>
      {hasFuel && <MetricCell label={m.strategy_fuel_rate()} metric="fuel" plots={fuel} settings={settings} />}
      {hasTires && <div className="grid min-w-0 grid-cols-1 gap-px @xl/stints:grid-cols-2">
        {wheels.map((wheel, index) => <MetricCell key={wheel} label={wheel} metric={index} plots={tires[index]!} domain={tireDomain} settings={settings} />)}
      </div>}
    </div>}
    {!hasFuel && <p role="status" className="px-3 py-2 text-app-label text-app-text-muted">{m.strategy_fuel_not_recorded()}</p>}
    {!hasTires && <p role="status" className="px-3 py-2 text-app-label text-app-text-muted">{m.strategy_tire_wear_not_recorded()}</p>}
  </>;
}

function MetricCell({ label, metric, plots, domain, settings }: { label: string; metric: StintMetric; plots: Plot[]; domain?: Domain; settings: ChartSettings }) {
  const { m } = useRaceStrategyHost();
  return <section role="group" aria-label={label} className="flex min-w-0 flex-col bg-app-bg">
    {plots.length === 0 && <>
      <h3 className="px-3 pt-2 text-app-label font-semibold text-app-text">{label}</h3>
      <p role="status" className="flex min-h-36 flex-1 items-center justify-center text-app-label text-app-text-muted">{m.strategy_unavailable()}</p>
    </>}
    {plots.map((plot) => {
      const unit = plot.unit === "L/lap" ? m.strategy_rate_litres({ value: "" }).trim() : m.strategy_rate_points({ value: "" }).trim();
      return <div key={plot.unit} className="flex min-w-0 flex-1 flex-col">
        <h3 className="flex items-baseline gap-1.5 px-3 pt-2 text-app-label font-semibold text-app-text">{label} <span className="text-app-compact font-normal text-app-text-muted">{unit}</span></h3>
        <RatePlot plot={plot} label={`${label} · ${unit}`} metric={metric} metricLabel={label} domain={domain ?? valueDomain([plot])} settings={settings} />
      </div>;
    })}
  </section>;
}

const plotLeft = 44, plotRight = 16, plotTop = 22, plotBottom = 24;
const labelCharacterWidth = 6.5;

/** Integer positions, first and last included, thinned until labels no longer collide. */
function axisTicks(lapCount: number, innerWidth: number) {
  const step = Math.max(1, Math.ceil(lapCount * 28 / Math.max(1, innerWidth)));
  const ticks: number[] = [];
  for (let position = 0; position < lapCount; position += step) ticks.push(position);
  const last = lapCount - 1;
  if (ticks.at(-1) !== last) {
    if (last - ticks.at(-1)! < step) ticks.pop();
    ticks.push(last);
  }
  return ticks;
}

/** Most detailed label style that fits every stint, so neighbouring stints read alike. */
function fittingBandLabels(bands: Band[], metric: StintMetric, lapWidth: number, m: RaceStrategyMessages) {
  const names = bands.map(({ stint }) => m.strategy_stint({ ordinal: stint.ordinal }));
  const detailed = bands.map(({ stint }, index) => [names[index], metric === "fuel" ? null : knownCompoundLabel(stint.compounds[metric] ?? null, m)].filter(Boolean).join(" · "));
  const styles = [detailed, names, bands.map(({ stint }) => String(stint.ordinal))];
  return styles.find((labels) => labels.every((label, index) => label.length * labelCharacterWidth <= (bands[index]!.end - bands[index]!.start + 1) * lapWidth - 4)) ?? [];
}

function RatePlot({ plot, label, metric, metricLabel, domain, settings: { axis, showP50, showP95, focusedLapId, onFocusLap } }: {
  plot: Plot; label: string; metric: StintMetric; metricLabel: string; domain: Domain; settings: ChartSettings;
}) {
  const { m } = useRaceStrategyHost();
  const { strategyRateText } = useStrategyFormat();
  const { ref, width, height } = useElementSize();
  const innerWidth = width - plotLeft - plotRight;
  const lapWidth = innerWidth / axis.laps.length;
  const bottom = height - plotBottom;
  const x = (position: number) => plotLeft + (position + 0.5) * lapWidth;
  const y = (value: number) => bottom - (value - domain.min) / (domain.max - domain.min) * (bottom - plotTop);
  const rate = (value: number) => strategyRateText({ value, unit: plot.unit, eligibleLaps: 1, source: "current-stint", provisional: false, unavailableReason: null } satisfies MetricRate);
  const bandLabels = fittingBandLabels(axis.bands, metric, lapWidth, m);
  const focusNearestLap = (event: PointerEvent<SVGSVGElement>) => {
    const pointerX = event.clientX - event.currentTarget.getBoundingClientRect().left;
    let nearest: Point | null = null;
    for (const { points } of plot.series) for (const point of points) {
      if (nearest == null || Math.abs(x(point.position) - pointerX) < Math.abs(x(nearest.position) - pointerX)) nearest = point;
    }
    if (nearest) onFocusLap(nearest.lap.lapId);
  };
  const focusedPosition = focusedLapId == null ? -1 : axis.laps.findIndex((lap) => lap.lapId === focusedLapId);
  return <div ref={ref} className="relative min-h-36 flex-1">
    {innerWidth > 0 && <svg data-testid="stint-lap-scatter-plot" data-point-count={plot.series.reduce((sum, series) => sum + series.points.length, 0)} role="group" aria-label={label} width={width} height={height} className="absolute inset-0" onPointerMove={focusNearestLap} onPointerDown={focusNearestLap}>
      {axis.bands.length > 1 && axis.bands.map(({ stint, start, end }, index) => {
        const left = plotLeft + start * lapWidth;
        const bandWidth = (end - start + 1) * lapWidth;
        const text = bandLabels[index];
        return <g key={stint.id}>
          {index % 2 === 0 && <rect x={left} y={4} width={bandWidth} height={bottom - 4} fill="var(--app-text)" opacity=".035" />}
          {text && <text x={left + bandWidth / 2} y={16} textAnchor="middle" className="fill-app-text-muted" fontSize="11">{text}</text>}
        </g>;
      })}
      {[domain.max, (domain.min + domain.max) / 2, domain.min].map((value) => <g key={value}>
        <line x1={plotLeft} x2={width - plotRight} y1={y(value)} y2={y(value)} stroke="var(--app-border)" />
        <text x={plotLeft - 8} y={y(value) + 4} textAnchor="end" className="fill-app-text-muted tabular-nums" fontSize="11">{(plot.unit === "L/lap" ? value : value * 100).toFixed(2)}</text>
      </g>)}
      {axisTicks(axis.laps.length, innerWidth).map((position, index) => <text key={position} x={x(position)} y={height - 7} textAnchor="middle" className="fill-app-text-muted tabular-nums" fontSize="11">{index === 0 ? m.strategy_lap_number({ lap: axis.laps[position]!.lapNumber }) : axis.laps[position]!.lapNumber}</text>)}
      {focusedPosition >= 0 && <line x1={x(focusedPosition)} x2={x(focusedPosition)} y1={plotTop} y2={bottom} stroke="var(--app-accent)" strokeOpacity=".5" />}
      {plot.series.map(({ stint, points, p50, p95 }) => {
        const band = axis.bands.find((item) => item.stint === stint)!;
        const x1 = plotLeft + band.start * lapWidth + 2;
        const x2 = plotLeft + (band.end + 1) * lapWidth - 2;
        return <g key={stint.id}>
          <polyline points={points.map((point) => `${x(point.position)},${y(point.value)}`).join(" ")} fill="none" stroke="var(--app-accent)" strokeOpacity=".35" strokeWidth="1.5" strokeLinejoin="round" />
          {showP50 && p50 != null && <line data-testid="stint-p50-overlay" x1={x1} x2={x2} y1={y(p50)} y2={y(p50)} stroke="var(--app-text)" strokeOpacity=".7" strokeWidth="1.5"><title>{m.strategy_percentile_p50()} {rate(p50)}</title></line>}
          {showP95 && p95 != null && <line data-testid="stint-p95-overlay" x1={x1} x2={x2} y1={y(p95)} y2={y(p95)} stroke="var(--app-text-muted)" strokeWidth="1.5" strokeDasharray="3 4"><title>{m.strategy_percentile_p95()} {rate(p95)}</title></line>}
        </g>;
      })}
      {plot.series.flatMap((series) => series.points).map(({ lap, position, value, compound }) => {
        const focused = lap.lapId === focusedLapId;
        const focus = () => onFocusLap(lap.lapId);
        const description = [m.strategy_lap_number({ lap: lap.lapNumber }), `${metricLabel} ${rate(value)}`, knownCompoundLabel(compound, m)].filter(Boolean).join(" · ");
        return <g key={lap.lapId}>
          <circle data-lap-id={lap.lapId} data-lap-number={lap.lapNumber} data-value={value} tabIndex={0} role="button" aria-pressed={focused} aria-label={description} cx={x(position)} cy={y(value)} r="12" fill="transparent" className="cursor-pointer outline-none" onClick={focus} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); focus(); } }} onFocus={focus}><title>{description}</title></circle>
          <circle cx={x(position)} cy={y(value)} r={focused ? 5.5 : 3.5} pointerEvents="none" fill="var(--app-accent)" stroke={focused ? "var(--app-text)" : "var(--app-bg)"} strokeWidth={focused ? 2 : 1.5} />
        </g>;
      })}
    </svg>}
  </div>;
}
