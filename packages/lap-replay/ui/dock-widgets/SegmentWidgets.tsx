import { useCallback, useMemo } from "react";
import { WHEEL_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { useMessages, useUnits } from "../host";
import type { ReplaySession, SpectateLap, SpectateSample, SpectateSegment, SpectateSnapshot } from "../../contracts/spectate";
import type { ReplayMessages } from "../../contracts/messages";
import { lapDistanceOrigin, PEDAL_SCALE, type AnalyticsWindow } from "../spectate-analytics";
import type { SegmentPlot, SegmentTrace } from "./catalog";
import { drawAxes, LAP_COLORS, LayeredCanvas, Legend, linearScale, padded, plotFrame, SINGLE_COLOR, WHEEL_LABELS, ScopeHeading, type Draw } from "./charts";
import {
  evenEdges, extentOf, PLOT_SERIES, RAD_TO_DEG, plotPoints, plotPointsAt, readNumber, replayWindows, segmentIndexAt, segmentOffset, segmentSamples, segmentSpan, timeHistogram,
  type Extent, type Values,
} from "./segment-data";

type Side = "a" | "b";
interface SegmentLap { side: Side; lap: SpectateLap; samples: readonly SpectateSample[]; origin: number; color: string }
interface Segment { window: AnalyticsWindow | null; laps: readonly SegmentLap[]; scope: string }

const sideLaps = (pair: ReplaySession) => pair.b ? [["a", pair.a], ["b", pair.b]] as const : [["a", pair.a]] as const;

/** The segment holding lap A's cursor, and each lap's samples inside it. */
function useSegment(pair: ReplaySession, segments: readonly SpectateSegment[], snapshot: SpectateSnapshot): Segment {
  const m = useMessages();
  const windows = useMemo(() => replayWindows(pair, segments), [pair, segments]);
  const index = segmentIndexAt(pair.a, windows, snapshot.a?.distance);
  const laps = useMemo(() => index < 0 ? [] : sideLaps(pair).map(([side, lap]): SegmentLap => ({
    side, lap, samples: segmentSamples(lap, windows)[index]!, origin: lapDistanceOrigin(lap), color: pair.b ? LAP_COLORS[side] : SINGLE_COLOR,
  })), [pair, windows, index]);
  const window = index < 0 ? null : windows[index]!;
  return { window, laps, scope: window ? window.name || m.label_lap() : m.spectate_analytics_outside() };
}

function lapLegend(pair: ReplaySession) {
  return pair.b ? [{ label: "A", color: LAP_COLORS.a }, { label: "B", color: LAP_COLORS.b }] : [];
}
const unitLabel = (label: string, unit: string | null | undefined) => unit ? `${label} (${unit})` : label;

interface PlotAxes { x: string; y: string; mapX: (value: number) => number; symmetric: boolean }
function plotAxes(plot: SegmentPlot, m: ReplayMessages, speed: (value: number) => number, speedLabel: string): PlotAxes {
  const lateral = m.cars_lateral_g(), longitudinal = m.iracing_live_longitudinal_g();
  const identity = (value: number) => value;
  switch (plot) {
    case "gg": return { x: lateral, y: longitudinal, mapX: identity, symmetric: true };
    case "steer-lateral": return { x: m.analyse_chart_steering(), y: lateral, mapX: identity, symmetric: false };
    case "rpm-speed": return { x: unitLabel(m.label_speed(), speedLabel), y: m.dataguide_rpm(), mapX: speed, symmetric: false };
    case "brake-longitudinal": return { x: unitLabel(m.chart_brake(), "%"), y: longitudinal, mapX: (value) => value * 100, symmetric: false };
    case "slip-lateral": return { x: unitLabel(m.chart_slip_angle(), "°"), y: lateral, mapX: (value) => value * RAD_TO_DEG, symmetric: false };
  }
}

/** Every sample of the cursor's segment as a scatter, on lap-wide axes so segments compare at a glance. */
export function SegmentPlotWidget({ pair, segments, snapshot, plot, title }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot; plot: SegmentPlot; title: string }) {
  const m = useMessages();
  const units = useUnits(pair.gameId);
  const segment = useSegment(pair, segments, snapshot);
  const axes = useMemo(() => plotAxes(plot, m, units.speed, units.speedLabel), [plot, m, units]);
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
    for (const lap of segment.laps) {
      const points = plotPoints(lap.samples, plot);
      ctx.globalAlpha = wheelSeries && lap.side === "b" ? 0.3 : 0.6;
      for (let series = 0; series < PLOT_SERIES[plot]; series++) {
        ctx.fillStyle = wheelSeries ? WHEEL_COLOR_VARS[series]! : lap.color;
        for (let index = 0; index < points.length; index++) {
          if (points.series[index] !== series) continue;
          ctx.fillRect(scale.toX(axes.mapX(points.x[index]!)) - 1, scale.toY(points.y[index]!) - 1, 2, 2);
        }
      }
    }
    ctx.globalAlpha = 1;
  }, [segment.laps, plot, extents, axes, wheelSeries]);

  const valuesA = snapshot.a?.values, valuesB = snapshot.b?.values;
  const overlay = useCallback<Draw>((ctx, width, height) => {
    if (!segment.window) return;
    const scale = linearScale(plotFrame(width, height), extents.x, extents.y);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "var(--app-text)";
    for (const [side, values] of [["a", valuesA], ["b", pair.b ? valuesB : undefined]] as const) {
      if (!values) continue;
      for (const point of plotPointsAt(values, plot)) {
        ctx.fillStyle = wheelSeries ? WHEEL_COLOR_VARS[point.series]! : pair.b ? LAP_COLORS[side] : SINGLE_COLOR;
        ctx.beginPath();
        ctx.arc(scale.toX(axes.mapX(point.x)), scale.toY(point.y), 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }, [segment.window, extents, axes, plot, wheelSeries, valuesA, valuesB, pair.b]);

  const legend = wheelSeries ? WHEEL_LABELS.map((label, wheel) => ({ label, color: WHEEL_COLOR_VARS[wheel]! })) : lapLegend(pair);
  return <section data-dock-segment-widget={plot} data-segment-points={segment.laps.reduce((sum, lap) => sum + plotPoints(lap.samples, plot).length, 0)} className="pb-2">
    <ScopeHeading scope={segment.scope} />
    {legend.length > 0 && <Legend items={legend} />}
    <div className="px-2 pt-1"><LayeredCanvas height={220} base={base} overlay={overlay} label={`${title}: ${axes.x} / ${axes.y}`} /></div>
  </section>;
}

interface Lane { id: string; label: string; color: string; extent: Extent; read: (values: Values) => number | null }
const LANE_HEIGHT = 46;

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
  const m = useMessages();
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
  }, [pair, m, units]);
}

/** Speed and driver inputs across the cursor's segment, with the cursor marked. */
export function SegmentTracesWidget({ pair, segments, snapshot, title }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot; title: string }) {
  const segment = useSegment(pair, segments, snapshot);
  const lanes = useInputLanes(pair);
  const height = lanes.length * LANE_HEIGHT;
  const span = segment.window ? segmentSpan(segment.window, segment.laps[0]?.samples ?? []) : 0;

  const base = useCallback<Draw>((ctx, width) => {
    if (!segment.window || span <= 0) return;
    ctx.font = "10px sans-serif";
    ctx.textBaseline = "top";
    lanes.forEach((lane, row) => {
      const top = row * LANE_HEIGHT;
      ctx.strokeStyle = "var(--app-border)";
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(0, top + LANE_HEIGHT - 0.5); ctx.lineTo(width, top + LANE_HEIGHT - 0.5); ctx.stroke();
      ctx.fillStyle = "var(--app-text-muted)";
      ctx.fillText(lane.label, 4, top + 2);
      const scale = linearScale({ x: 0, y: top + 14, width, height: LANE_HEIGHT - 18 }, { min: 0, max: span }, lane.extent);
      for (const lap of segment.laps) {
        ctx.strokeStyle = pair.b ? lap.color : lane.color;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        let previous: SpectateSample | null = null;
        for (const sample of lap.samples) {
          const value = lane.read(sample.values);
          if (value === null || !Number.isFinite(sample.distance)) { previous = null; continue; }
          const x = scale.toX(segmentOffset(segment.window!, lap.origin, sample.distance)), y = scale.toY(value);
          if (previous && previous.run === sample.run) ctx.lineTo(x, y); else ctx.moveTo(x, y);
          previous = sample;
        }
        ctx.stroke();
      }
    });
  }, [segment, lanes, span, pair.b]);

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

  return <section data-dock-segment-widget="traces" className="pb-2">
    <ScopeHeading scope={segment.scope} />
    <Legend items={lapLegend(pair)} />
    {height > 0 && <div className="px-2 pt-1"><LayeredCanvas height={height} base={base} overlay={overlay} label={`${title}: ${segment.scope}`} /></div>}
  </section>;
}

const HISTOGRAM_BINS = 10;
/** Share of segment time spent at each input level and speed. */
export function SegmentHistogramsWidget({ pair, segments, snapshot }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot }) {
  const m = useMessages();
  const segment = useSegment(pair, segments, snapshot);
  const lanes = useInputLanes(pair);
  const histograms = useMemo(() => lanes.map((lane) => {
    const edges = evenEdges(lane.extent.min, lane.extent.max, HISTOGRAM_BINS);
    return { lane, laps: segment.laps.map((lap) => ({ lap, shares: timeHistogram(lap.samples, lane.read, edges) })) };
  }), [lanes, segment.laps]);
  const edgeText = (lane: Lane, value: number) => lane.extent.max === PEDAL_SCALE ? `${Math.round(value / PEDAL_SCALE * 100)}%` : String(Math.round(value));
  return <section data-dock-segment-widget="histograms" className="pb-2">
    <ScopeHeading scope={segment.scope} />
    <Legend items={lapLegend(pair)} />
    <p className="px-3 pt-1 text-app-caption text-app-text-muted">{m.spectate_widget_time_share()}</p>
    <div className="grid gap-2 px-3 pt-1">
      {histograms.map(({ lane, laps }) => {
        const peak = Math.max(0.0001, ...laps.flatMap(({ shares }) => shares));
        return <div key={lane.id} data-histogram={lane.id}>
          <div className="text-app-caption text-app-text-secondary">{lane.label}</div>
          <div className="flex h-10 items-end gap-px border-b border-app-border">
            {Array.from({ length: HISTOGRAM_BINS }, (_, bin) => <div key={bin} className="flex h-full flex-1 items-end gap-px">
              {laps.map(({ lap, shares }) => <div key={lap.side} className="flex-1 rounded-t-sm" title={`${lap.side.toUpperCase()} ${Math.round(shares[bin]! * 100)}%`}
                style={{ height: `${shares[bin]! / peak * 100}%`, background: pair.b ? lap.color : lane.color }} />)}
            </div>)}
          </div>
          <div className="flex justify-between text-app-caption tabular-nums text-app-text-muted"><span>{edgeText(lane, lane.extent.min)}</span><span>{edgeText(lane, lane.extent.max)}</span></div>
        </div>;
      })}
    </div>
  </section>;
}

export function SegmentWidget({ pair, segments, snapshot, widget, title }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot; widget: SegmentPlot | SegmentTrace; title: string }) {
  if (widget === "traces") return <SegmentTracesWidget pair={pair} segments={segments} snapshot={snapshot} title={title} />;
  if (widget === "histograms") return <SegmentHistogramsWidget pair={pair} segments={segments} snapshot={snapshot} />;
  return <SegmentPlotWidget pair={pair} segments={segments} snapshot={snapshot} plot={widget} title={title} />;
}
