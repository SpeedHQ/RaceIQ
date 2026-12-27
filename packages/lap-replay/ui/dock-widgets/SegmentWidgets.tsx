import { useCallback, useMemo, useState } from "react";
import { EMPTY_VALUE } from "@raceiq/shared/core/delta-format";
import { WHEEL_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { m } from "@raceiq/client-platform/messages";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { ReplaySession, SpectateLap, SpectateSample, SpectateSegment, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { lapDistanceOrigin, PEDAL_SCALE, type AnalyticsWindow } from "../spectate-analytics";
import type { SegmentPlot, SegmentTrace } from "./catalog";
import { ChartArea, drawAxes, LAP_COLORS, LapLegend, LayeredCanvas, Legend, linearScale, padded, plotFrame, SINGLE_COLOR, tickFont, WHEEL_LABELS, WIDGET_ROOT, ScopeHeading, type Draw } from "./charts";
import { sharedReadings } from "./readings";
import {
  evenEdges, extentOf, PLOT_SERIES, RAD_TO_DEG, plotPoints, plotPointsAt, readNumber, replayWindows, segmentIndexAt, segmentOffset, segmentSamples, segmentSpan, timeHistogram,
  type Extent, type Values,
} from "./segment-data";

type Side = "a" | "b";
interface SegmentLap { side: Side; lap: SpectateLap; samples: readonly SpectateSample[]; origin: number; color: string }
interface Segment { windows: AnalyticsWindow[]; index: number; window: AnalyticsWindow | null; laps: readonly SegmentLap[]; scope: string }

const sideLaps = (pair: ReplaySession) => pair.b ? [["a", pair.a], ["b", pair.b]] as const : [["a", pair.a]] as const;

/** The segment holding lap A's cursor, and each lap's samples inside it. */
function useSegment(pair: ReplaySession, segments: readonly SpectateSegment[], snapshot: SpectateSnapshot): Segment {
  const windows = useMemo(() => replayWindows(pair, segments), [pair, segments]);
  const index = segmentIndexAt(pair.a, windows, snapshot.a?.distance);
  const laps = useMemo(() => index < 0 ? [] : sideLaps(pair).map(([side, lap]): SegmentLap => ({
    side, lap, samples: segmentSamples(lap, windows)[index]!, origin: lapDistanceOrigin(lap), color: pair.b ? LAP_COLORS[side] : SINGLE_COLOR,
  })), [pair, windows, index]);
  const window = index < 0 ? null : windows[index]!;
  return { windows, index, window, laps, scope: window ? window.name || m.label_lap() : m.spectate_analytics_outside() };
}

const unitLabel = (label: string, unit: string | null | undefined) => unit ? `${label} (${unit})` : label;

interface PlotAxes { x: string; y: string; mapX: (value: number) => number; symmetric: boolean }
function plotAxes(plot: SegmentPlot, speed: (value: number) => number, speedLabel: string): PlotAxes {
  const lateral = m.iracing_live_lateral_g(), longitudinal = m.iracing_live_longitudinal_g();
  const identity = (value: number) => value;
  switch (plot) {
    case "gg": return { x: lateral, y: longitudinal, mapX: identity, symmetric: true };
    case "steer-lateral": return { x: m.analyse_chart_steering(), y: lateral, mapX: identity, symmetric: false };
    case "rpm-speed": return { x: unitLabel(m.label_speed(), speedLabel), y: m.dataguide_rpm(), mapX: speed, symmetric: false };
    case "brake-longitudinal": return { x: unitLabel(m.chart_brake(), "%"), y: longitudinal, mapX: (value) => value * 100, symmetric: false };
    case "slip-lateral": return { x: unitLabel(m.chart_slip_angle(), "°"), y: lateral, mapX: (value) => value * RAD_TO_DEG, symmetric: false };
  }
}

/** Lap A draws as a solid mark and lap B as a ring, so the laps differ by shape and not by colour or opacity. */
function LapMarkKey() {
  return <div data-lap-mark-key className="flex items-center gap-3 pb-1 text-app-caption text-app-text-muted">
    <span className="flex items-center gap-1"><span aria-hidden className="size-2 rounded-full bg-app-text" /><b className="font-semibold" style={{ color: LAP_COLORS.a }}>A</b></span>
    <span className="flex items-center gap-1"><span aria-hidden className="size-2 rounded-full border-2 border-app-text" /><b className="font-semibold" style={{ color: LAP_COLORS.b }}>B</b></span>
  </div>;
}

type PlotScale = ReturnType<typeof linearScale>;
/** Lap B's points are hollow rings and lap A's solid squares, so both stay legible where they overlap. */
function drawPlotSeries(ctx: CanvasRenderingContext2D, points: ReturnType<typeof plotPoints>, series: number, hollow: boolean, scale: PlotScale, mapX: (value: number) => number) {
  ctx.beginPath();
  for (let index = 0; index < points.length; index++) {
    if (points.series[index] !== series) continue;
    const x = scale.toX(mapX(points.x[index]!)), y = scale.toY(points.y[index]!);
    if (hollow) ctx.rect(x - 2, y - 2, 4, 4); else ctx.fillRect(x - 1, y - 1, 2, 2);
  }
  if (hollow) ctx.stroke();
}
function drawCursorMark(ctx: CanvasRenderingContext2D, x: number, y: number, hollow: boolean, color: string) {
  ctx.beginPath();
  ctx.arc(x, y, hollow ? 5 : 4, 0, Math.PI * 2);
  ctx.fillStyle = hollow ? "var(--app-bg)" : color;
  ctx.strokeStyle = hollow ? color : "var(--app-text)";
  ctx.lineWidth = hollow ? 2.5 : 2;
  ctx.fill();
  ctx.stroke();
}

/** Every sample of the cursor's segment as a scatter, on lap-wide axes so segments compare at a glance. */
function SegmentPlotWidget({ pair, segments, snapshot, plot, title }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot; plot: SegmentPlot; title: string }) {
  const units = useUnits(pair.gameId);
  const segment = useSegment(pair, segments, snapshot);
  const axes = useMemo(() => plotAxes(plot, units.speed, units.speedLabel), [plot, units]);
  const extents = useMemo((): { x: Extent; y: Extent } => {
    let x: Extent | null = null, y: Extent | null = null;
    for (const [, lap] of sideLaps(pair)) {
      const points = plotPoints(lap.samples, plot);
      x = extentOf(points.x, points.length, x);
      y = extentOf(points.y, points.length, y);
    }
    const mapped = x && { min: axes.mapX(x.min), max: axes.mapX(x.max) };
    if (axes.symmetric) {
      const reach = Math.max(1, ...[mapped, y].flatMap((extent) => extent ? [Math.abs(extent.min), Math.abs(extent.max)] : [])) * 1.05;
      return { x: { min: -reach, max: reach }, y: { min: -reach, max: reach } };
    }
    return { x: padded(mapped, { min: 0, max: 1 }), y: padded(y, { min: 0, max: 1 }) };
  }, [pair, plot, axes]);
  const wheelSeries = PLOT_SERIES[plot] > 1;

  const base = useCallback<Draw>((ctx, width, height) => {
    const scale = linearScale(drawAxes(ctx, width, height, extents.x, extents.y, axes), extents.x, extents.y);
    ctx.globalAlpha = 0.7;
    ctx.lineWidth = 1;
    // B is drawn first so A's marks land on top.
    for (const lap of [...segment.laps].reverse()) {
      const points = plotPoints(lap.samples, plot);
      for (let series = 0; series < PLOT_SERIES[plot]; series++) {
        const color = wheelSeries ? WHEEL_COLOR_VARS[series]! : lap.color;
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        drawPlotSeries(ctx, points, series, lap.side === "b", scale, axes.mapX);
      }
    }
    ctx.globalAlpha = 1;
  }, [segment.laps, plot, extents, axes, wheelSeries]);

  const valuesA = snapshot.a?.values, valuesB = snapshot.b?.values;
  const overlay = useCallback<Draw>((ctx, width, height) => {
    if (!segment.window) return;
    const scale = linearScale(plotFrame(width, height), extents.x, extents.y);
    for (const [side, values] of [["a", valuesA], ["b", pair.b ? valuesB : undefined]] as const) {
      if (!values) continue;
      for (const point of plotPointsAt(values, plot)) {
        const color = wheelSeries ? WHEEL_COLOR_VARS[point.series]! : pair.b ? LAP_COLORS[side] : SINGLE_COLOR;
        drawCursorMark(ctx, scale.toX(axes.mapX(point.x)), scale.toY(point.y), side === "b", color);
      }
    }
  }, [segment.window, extents, axes, plot, wheelSeries, valuesA, valuesB, pair.b]);

  return <section data-dock-segment-widget={plot} data-segment-points={segment.laps.reduce((sum, lap) => sum + plotPoints(lap.samples, plot).length, 0)} className={WIDGET_ROOT}>
    <ScopeHeading scope={segment.scope} />
    <div className="flex flex-wrap items-center gap-x-3">
      {wheelSeries ? <Legend items={WHEEL_LABELS.map((label, wheel) => ({ label, color: WHEEL_COLOR_VARS[wheel]! }))} /> : <LapLegend compare={!!pair.b} />}
      {pair.b && <LapMarkKey />}
    </div>
    <ChartArea minHeight={140} className="-mx-1.5"><LayeredCanvas base={base} overlay={overlay} label={`${title}: ${axes.x} / ${axes.y}`} /></ChartArea>
  </section>;
}

interface Lane { id: string; label: string; color: string; extent: Extent; read: (values: Values) => number | null }
const LANE_LABEL = 14, LANE_PAD = 4;

function drawLaneFrame(ctx: CanvasRenderingContext2D, label: string, top: number, width: number, laneHeight: number) {
  ctx.strokeStyle = "var(--app-border)";
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, Math.round(top + laneHeight) - 0.5); ctx.lineTo(width, Math.round(top + laneHeight) - 0.5); ctx.stroke();
  ctx.fillStyle = "var(--app-text-muted)";
  ctx.fillText(label, 0, top + 2);
}
function drawLaneTrace(ctx: CanvasRenderingContext2D, lane: Lane, lap: SegmentLap, window: AnalyticsWindow, scale: PlotScale) {
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  let previous: SpectateSample | null = null;
  for (const sample of lap.samples) {
    const value = lane.read(sample.values);
    if (value === null || !Number.isFinite(sample.distance)) { previous = null; continue; }
    const x = scale.toX(segmentOffset(window, lap.origin, sample.distance)), y = scale.toY(value);
    if (previous && previous.run === sample.run) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    previous = sample;
  }
  ctx.stroke();
}
function drawBrakePoint(ctx: CanvasRenderingContext2D, x: number, top: number, laneHeight: number) {
  ctx.lineWidth = 1;
  ctx.setLineDash([2, 3]);
  ctx.beginPath(); ctx.moveTo(x, top + LANE_LABEL); ctx.lineTo(x, top + laneHeight - 1); ctx.stroke();
  ctx.setLineDash([]);
}
function drawApex(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.lineWidth = 1.75;
  ctx.fillStyle = "var(--app-bg)";
  ctx.beginPath(); ctx.arc(x, y, 3.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
}

function lapExtent(pair: ReplaySession, read: (values: Values) => number | null): Extent | null {
  let min = Infinity, max = -Infinity;
  for (const [, lap] of sideLaps(pair)) for (const sample of lap.samples) {
    const value = read(sample.values);
    if (value === null) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min <= max ? { min, max } : null;
}

function useInputLanes(pair: ReplaySession): Lane[] {
  const units = useUnits(pair.gameId);
  return useMemo(() => {
    const speed = (values: Values) => { const value = readNumber(values, "motion.speed"); return value === null ? null : units.speed(value); };
    const throttle = (values: Values) => readNumber(values, "inputs.accel");
    const brake = (values: Values) => readNumber(values, "inputs.brake");
    const steer = (values: Values) => readNumber(values, "inputs.steer");
    const speedExtent = lapExtent(pair, speed), steerExtent = lapExtent(pair, steer);
    const steerReach = steerExtent ? Math.max(Math.abs(steerExtent.min), Math.abs(steerExtent.max), 1e-6) : 1;
    const lanes: (Lane | null)[] = [
      speedExtent && { id: "speed", label: unitLabel(m.label_speed(), units.speedLabel), color: "var(--telemetry-speed)", extent: { min: 0, max: Math.max(1, speedExtent.max) }, read: speed },
      lapExtent(pair, throttle) && { id: "throttle", label: m.chart_throttle(), color: "var(--ch-throttle)", extent: { min: 0, max: PEDAL_SCALE }, read: throttle },
      lapExtent(pair, brake) && { id: "brake", label: m.chart_brake(), color: "var(--ch-brake)", extent: { min: 0, max: PEDAL_SCALE }, read: brake },
      steerExtent && { id: "steer", label: m.analyse_chart_steering(), color: "var(--ch-steer)", extent: { min: -steerReach, max: steerReach }, read: steer },
    ];
    return lanes.filter((lane): lane is Lane => lane !== null);
  }, [pair, units]);
}

/** Speed and driver inputs across the cursor's segment, with each lap's brake point and apex marked and the cursor drawn. */
function SegmentTracesWidget({ pair, segments, snapshot, title }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot; title: string }) {
  const units = useUnits(pair.gameId);
  const segment = useSegment(pair, segments, snapshot);
  const lanes = useInputLanes(pair);
  const span = segment.window ? segmentSpan(segment.window, segment.laps[0]?.samples ?? []) : 0;
  // Brake point and apex per lap, from the same section stats the stat widgets print.
  const marks = useMemo(() => segment.index < 0 ? [] : segment.laps.map((lap) => {
    const stats = sharedReadings(lap.lap, segment.windows, pair.gameId).stats[segment.index];
    return { color: lap.color, brakePoint: stats?.braking?.point ?? null, apex: stats?.apex ?? null };
  }), [segment, pair.gameId]);

  const base = useCallback<Draw>((ctx, width, height) => {
    const { window } = segment;
    if (!window || span <= 0 || !lanes.length) return;
    const laneHeight = height / lanes.length;
    ctx.font = tickFont(ctx.canvas);
    ctx.textBaseline = "top";
    lanes.forEach((lane, row) => {
      const top = row * laneHeight;
      drawLaneFrame(ctx, lane.label, top, width, laneHeight);
      const scale = linearScale({ x: 0, y: top + LANE_LABEL + LANE_PAD, width, height: Math.max(1, laneHeight - LANE_LABEL - LANE_PAD * 2) }, { min: 0, max: span }, lane.extent);
      for (const lap of segment.laps) {
        ctx.strokeStyle = pair.b ? lap.color : lane.color;
        drawLaneTrace(ctx, lane, lap, window, scale);
      }
      for (const mark of marks) {
        ctx.strokeStyle = pair.b ? mark.color : "var(--app-text)";
        if (lane.id === "brake" && mark.brakePoint !== null) drawBrakePoint(ctx, Math.round(scale.toX(mark.brakePoint)) + 0.5, top, laneHeight);
        if (lane.id === "speed" && mark.apex) drawApex(ctx, scale.toX(mark.apex.at), scale.toY(units.speed(mark.apex.speed)));
      }
    });
  }, [segment, lanes, span, pair.b, marks, units]);

  const distanceA = snapshot.a?.distance, distanceB = snapshot.b?.distance;
  const overlay = useCallback<Draw>((ctx, width, chartHeight) => {
    if (!segment.window || span <= 0) return;
    ctx.lineWidth = 1.5;
    for (const lap of segment.laps) {
      const distance = lap.side === "a" ? distanceA : distanceB;
      if (distance === null || distance === undefined || !Number.isFinite(distance)) continue;
      const x = segmentOffset(segment.window, lap.origin, distance) / span * width;
      ctx.strokeStyle = pair.b ? lap.color : "var(--app-text)";
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, chartHeight); ctx.stroke();
    }
  }, [segment, span, distanceA, distanceB, pair.b]);

  return <section data-dock-segment-widget="traces" className={WIDGET_ROOT}>
    <ScopeHeading scope={segment.scope} />
    <LapLegend compare={!!pair.b} />
    {lanes.length > 0 && <ChartArea minHeight={lanes.length * 40}><LayeredCanvas base={base} overlay={overlay} label={`${title}: ${segment.scope}`} /></ChartArea>}
  </section>;
}

const HISTOGRAM_BINS = 10;
const percent = (share: number) => `${Math.round(share * 100)}%`;
const signedPercent = (points: number) => points > 0 ? `+${points}%` : points < 0 ? `−${-points}%` : "0%";

function binOf(edges: readonly number[], value: number): number {
  const bin = edges.findIndex((edge, at) => at > 0 && value <= edge) - 1;
  return bin < 0 ? (value < edges[0]! ? 0 : edges.length - 2) : bin;
}

interface HistogramLaps { lap: SegmentLap; shares: readonly number[] }
function HistogramLane({ lane, edges, laps, compare, cursorBin, edgeText }: { lane: Lane; edges: readonly number[]; laps: readonly HistogramLaps[]; compare: boolean; cursorBin: number | null; edgeText: (lane: Lane, value: number) => string }) {
  const [pointed, setPointed] = useState<number | null>(null);
  const active = pointed ?? cursorBin;
  const peak = Math.max(0.0001, ...laps.flatMap(({ shares }) => shares));
  const range = (bin: number) => `${edgeText(lane, edges[bin]!)}–${edgeText(lane, edges[bin + 1]!)}`;
  const share = (side: Side, bin: number) => laps.find(({ lap }) => lap.side === side)?.shares[bin];
  const difference = (bin: number) => {
    const a = share("a", bin), b = share("b", bin);
    return a === undefined || b === undefined ? null : Math.round(a * 100) - Math.round(b * 100);
  };
  const values = (bin: number) => {
    if (!compare) return percent(share("a", bin) ?? 0);
    const delta = difference(bin);
    return `A ${percent(share("a", bin) ?? 0)}, B ${percent(share("b", bin) ?? 0)}, A − B ${delta === null ? EMPTY_VALUE : signedPercent(delta)}`;
  };
  return <div data-histogram={lane.id} className="flex min-h-16 flex-1 flex-col">
    <div className="shrink-0 text-app-caption text-app-text-secondary">{lane.label}</div>
    <div className="flex min-h-0 flex-1 items-end gap-px border-b border-app-border pt-3" onPointerLeave={() => setPointed(null)}>
      {Array.from({ length: HISTOGRAM_BINS }, (_, bin) => <div key={bin} role="group" tabIndex={0} data-histogram-bin={bin} data-active={active === bin ? "" : undefined}
        aria-label={m.spectate_plot_bin_aria({ lane: lane.label, range: range(bin), values: values(bin) })}
        onPointerEnter={() => setPointed(bin)} onFocus={() => setPointed(bin)} onBlur={() => setPointed(null)}
        className="flex h-full flex-1 items-end gap-px rounded-t-sm outline-none focus-visible:ring-1 focus-visible:ring-app-accent data-[active]:bg-app-text/10">
        {laps.map(({ lap, shares }) => <div key={lap.side} className="relative flex-1 rounded-t-sm" title={`${lap.side.toUpperCase()} ${percent(shares[bin]!)}`}
          style={{ height: `${shares[bin]! / peak * 100}%`, background: compare ? lap.color : lane.color }}>
          {shares[bin]! >= 0.005 && <span aria-hidden className={`absolute inset-x-0 bottom-full hidden text-center text-[0.6875rem] leading-none tabular-nums text-app-text-muted ${compare ? "@[24rem]:block" : "@[16rem]:block"}`}>{Math.round(shares[bin]! * 100)}</span>}
        </div>)}
      </div>)}
    </div>
    <div className="flex shrink-0 justify-between text-app-caption tabular-nums text-app-text-muted"><span>{edgeText(lane, lane.extent.min)}</span><span>{edgeText(lane, lane.extent.max)}</span></div>
    <div data-histogram-readout className="flex min-h-5 shrink-0 flex-wrap items-center gap-x-2.5 text-app-detail tabular-nums text-app-text-secondary">
      {active === null ? <span className="text-app-text-muted">{EMPTY_VALUE}</span> : <>
        <span className="text-app-text-muted">{range(active)}</span>
        {laps.map(({ lap, shares }) => <span key={lap.side}>{compare && <b className="mr-0.5 font-semibold" style={{ color: lap.color }}>{lap.side.toUpperCase()}</b>}{percent(shares[active]!)}</span>)}
        {compare && <span><span className="text-app-text-muted">A − B </span>{difference(active) === null ? EMPTY_VALUE : signedPercent(difference(active)!)}</span>}
      </>}
    </div>
  </div>;
}

/** Share of segment time spent at each input level and speed. */
function SegmentHistogramsWidget({ pair, segments, snapshot }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot }) {
  const segment = useSegment(pair, segments, snapshot);
  const lanes = useInputLanes(pair);
  const histograms = useMemo(() => lanes.map((lane) => {
    const edges = evenEdges(lane.extent.min, lane.extent.max, HISTOGRAM_BINS);
    return { lane, edges, laps: segment.laps.map((lap) => ({ lap, shares: timeHistogram(lap.samples, lane.read, edges) })) };
  }), [lanes, segment.laps]);
  const edgeText = (lane: Lane, value: number) => lane.extent.max === PEDAL_SCALE ? `${Math.round(value / PEDAL_SCALE * 100)}%` : String(Math.round(value));
  const cursorValues = snapshot.a?.values;
  return <section data-dock-segment-widget="histograms" className={WIDGET_ROOT}>
    <ScopeHeading scope={segment.scope} />
    <LapLegend compare={!!pair.b} />
    <p className="shrink-0 pb-1 text-app-caption text-app-text-muted">{m.spectate_widget_time_share()}</p>
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {histograms.map(({ lane, edges, laps }) => {
        const value = segment.window && cursorValues ? lane.read(cursorValues) : null;
        return <HistogramLane key={lane.id} lane={lane} edges={edges} laps={laps} compare={!!pair.b} cursorBin={value === null ? null : binOf(edges, value)} edgeText={edgeText} />;
      })}
    </div>
  </section>;
}

export function SegmentWidget({ pair, segments, snapshot, widget, title }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot; widget: SegmentPlot | SegmentTrace; title: string }) {
  if (widget === "traces") return <SegmentTracesWidget pair={pair} segments={segments} snapshot={snapshot} title={title} />;
  if (widget === "histograms") return <SegmentHistogramsWidget pair={pair} segments={segments} snapshot={snapshot} />;
  return <SegmentPlotWidget pair={pair} segments={segments} snapshot={snapshot} plot={widget} title={title} />;
}
