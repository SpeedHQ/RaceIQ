import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { useMessages } from "./host"
import { useReplayHost } from "./host"
import { getTelemetryVariable, isTelemetryVariableId } from "@raceiq/shared/telemetry/catalog/query";
import { useUnits } from "./host"
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
import { DELTA_COLOR_VARS, deltaColor, WHEEL_COLOR_VARS } from "@raceiq/scene-3d/colors";

import type { SpectateController, ReplaySession, SpectateReading, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { ERS_DEPLOY_MODES, readERSDeployMode, buildERSModeRuns } from "./spectate-ers-mode";
import type { CornerFocusController } from "./corner-focus-react";
import { distanceRangeToTimeRange, type CornerTimeBand } from "./corner-focus-band";
import { buildSpectateChannels, channelValue, type SpectateChannel } from "./spectate-channels";
import { RACING_LINE_GAMES, type LapRacingLineComparison, type PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
const A_COLOR = "var(--comparison-lap-a)";
const B_COLOR = "var(--comparison-lap-b)";
const TARGET_COLOR = "var(--app-text)";
type TargetSpeed = ((reading: SpectateReading | null) => number | null) & {
  minima: (driven: (reading: SpectateReading) => number | null) => string;
};

function interpolateAt(xs: readonly number[], ys: readonly number[], at: number): number {
  let low = 0, high = xs.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (xs[mid]! < at) low = mid + 1; else high = mid;
  }
  if (low === 0 || xs[low] === at) return ys[low]!;
  const span = xs[low]! - xs[low - 1]!;
  return span > 0 ? ys[low - 1]! + (ys[low]! - ys[low - 1]!) * ((at - xs[low - 1]!) / span) : ys[low]!;
}
function lineDistanceAt(lapDistances: readonly number[], lineDistances: readonly number[], at: number, lineLength: number): number {
  let low = 0, high = lapDistances.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (lapDistances[mid]! < at) low = mid + 1; else high = mid;
  }
  if (low === 0) return lineDistances[0]!;
  const jump = Math.abs(lineDistances[low]! - lineDistances[low - 1]!);
  return jump > lineLength / 2 ? lineDistances[low - 1]! : interpolateAt(lapDistances, lineDistances, at);
}
type Extreme = { at: number | null; v: number | null };
function lowerOf(current: Extreme, at: number, v: number | null): Extreme {
  return v !== null && (current.v === null || v < current.v) ? { at, v } : current;
}
function collectLapSamples(pair: ReplaySession, lapLine: Extract<LapRacingLineComparison, { status: "ready" }>) {
  const frameIndex = new Map(pair.a.replay.envelopes.map((frame, index) => [frame, index] as const));
  const lapDistances: number[] = [], lineDistances: number[] = [], readings: SpectateReading[] = [];
  for (const sample of pair.a.samples) {
    const index = sample.frame ? frameIndex.get(sample.frame) : undefined;
    const lineDistance = index === undefined ? undefined : lapLine.distance[index];
    if (lineDistance === undefined || !Number.isFinite(lineDistance) || !Number.isFinite(sample.distance)) continue;
    lapDistances.push(sample.distance);
    lineDistances.push(lineDistance);
    readings.push({ time: sample.time, distance: sample.distance, pose: null, values: sample.values });
  }
  return { lapDistances, lineDistances, readings };
}
function lowestInRange(
  readings: readonly SpectateReading[],
  lineDistances: readonly number[],
  from: number,
  to: number,
  speed: (reading: SpectateReading) => number | null,
): Extreme {
  let lowest: Extreme = { at: null, v: null };
  for (let i = 0; i < readings.length; i++) {
    const lineAt = lineDistances[i]!;
    if (lineAt < from || lineAt > to) continue;
    lowest = lowerOf(lowest, lineAt, speed(readings[i]!));
  }
  return lowest;
}
function cornerMinima(
  corner: { index: number; brakeAt: number; fullThrottleAt: number },
  readings: readonly SpectateReading[],
  lineDistances: readonly number[],
  driven: (reading: SpectateReading) => number | null,
  target: (reading: SpectateReading | null) => number | null,
) {
  const drivenMin = lowestInRange(readings, lineDistances, corner.brakeAt, corner.fullThrottleAt, driven);
  const targetMin = lowestInRange(readings, lineDistances, corner.brakeAt, corner.fullThrottleAt, target);
  return { index: corner.index, driven: drivenMin.at, target: targetMin.at, drivenSpeed: drivenMin.v, targetSpeed: targetMin.v };
}
function buildTargetSpeed(pair: ReplaySession, line: PersonalRacingLine | undefined, lapLine: LapRacingLineComparison | undefined, convert: (speed: number) => number): TargetSpeed | null {
  if (line?.status !== "ready" || lapLine?.status !== "ready") return null;
  const { lapDistances, lineDistances, readings } = collectLapSamples(pair, lapLine);
  if (!lapDistances.length || !line.line.distance.length) return null;
  const at = (reading: SpectateReading | null): number | null => reading?.distance == null ? null : convert(interpolateAt(line.line.distance, line.line.speed, lineDistanceAt(lapDistances, lineDistances, reading.distance, line.line.length)));
  const minima = (driven: (reading: SpectateReading) => number | null) => JSON.stringify(line.corners.map((corner) => cornerMinima(corner, readings, lineDistances, driven, at)));
  return Object.assign(at, { minima });
}

export type Category = "inputs" | "motion" | "engine" | "fuel" | "tires" | "suspension" | "brakes" | "other";
export const CATEGORY_LABELS = {
  inputs: "overlay_inputs", motion: "analyse_section_dynamics", engine: "label_engine", fuel: "label_fuel",
  tires: "label_tires", suspension: "chart_suspension", brakes: "spectate_brake", other: "analyse_other_group",
} as const;
const WINDOW_STORAGE_KEY = "spectate-chart-window-seconds";
function readWindowSeconds(): 5 | 10 {
  try { return typeof localStorage !== "undefined" && localStorage.getItem(WINDOW_STORAGE_KEY) === "5" ? 5 : 10; }
  catch { return 10; }
}
export function classify(channel: SpectateChannel): Category {
  const meta = isTelemetryVariableId(channel.id) ? getTelemetryVariable(channel.id) : undefined;
  const id = meta?.id ?? channel.id;
  const groupId = meta?.parentId ?? "";
  if (id.startsWith("inputs.")) return "inputs";
  if (id.startsWith("motion.") || channel.derived === "g-force" || channel.derived === "balance") return "motion";
  if (groupId.startsWith("engine") || id.startsWith("engine.")) return "engine";
  if (groupId.startsWith("fuel") || id.startsWith("fuel.")) return "fuel";
  if (groupId.startsWith("tires") || groupId.startsWith("wheels") || id.startsWith("tire.") || id.startsWith("tires.") || id.startsWith("tyres.") || id.startsWith("wheels.") || channel.derived === "grip" || channel.derived === "wear-rate") return "tires";
  if (groupId.startsWith("suspension") || id.startsWith("suspension.") || channel.derived === "compression-bias") return "suspension";
  if (groupId.startsWith("brakes") || id.startsWith("brakes.")) return "brakes";
  return "other";
}
const WHEEL_ORDER = ["FL", "FR", "RL", "RR"];
function isFourWheelChannel(channel: SpectateChannel): boolean {
  return channel.components.length === WHEEL_ORDER.length
    && channel.components.every((component, index) => component.label === WHEEL_ORDER[index]);
}
// Anchor vertices to recorded time, not the moving viewport. Otherwise sharp
// B inputs are resampled into different shapes on every playback frame.
const WINDOW_TICKS: Record<5 | 10, number[]> = {
  5: Array.from({ length: 102 }, (_, i) => i - 50),
  10: Array.from({ length: 202 }, (_, i) => i - 100),
};
const windowCache = new WeakMap<SpectateController, { key: string; points: { time: number; a: SpectateReading | null; b: SpectateReading | null }[] }>();
function sampleWindow(controller: SpectateController, snapshot: SpectateSnapshot, seconds: 5 | 10) {
  const tick = Math.floor(snapshot.time * 10);
  const key = `${seconds}:${tick}:${snapshot.positionLock}`;
  const cached = windowCache.get(controller);
  if (cached?.key === key) return cached.points;
  const points = WINDOW_TICKS[seconds].map((offset) => {
    const time = (tick + offset) / 10;
    const { a, b } = controller.sample(time, false);
    return { time, a, b };
  });
  windowCache.set(controller, { key, points });
  return points;
}

type WindowPoint = ReturnType<typeof sampleWindow>[number];
type ChartSeries = { side: "a" | "b"; component: SpectateChannel["components"][number]; color: string };
type ChartPlot = {
  ctx: CanvasRenderingContext2D;
  left: number; right: number; top: number; bottom: number;
  min: number; span: number;
  windowSeconds: 5 | 10;
  time: number;
};
type ChannelReader = (reading: SpectateReading | null, source: SpectateChannel, side: "a" | "b", component?: string) => number | null;

function buildSeries(channel: SpectateChannel, mode: { groupComponents: boolean; single: boolean }, primaryColor: string): ChartSeries[] {
  const component = channel.components[0] ?? { key: "", label: "" };
  if (mode.groupComponents) return channel.components.map((wheel, index) => ({ side: "a" as const, component: wheel, color: WHEEL_COLOR_VARS[index]! }));
  if (mode.single || channel.derived === "delta") return [{ side: "a", component, color: primaryColor }];
  return [{ side: "a", component, color: A_COLOR }, { side: "b", component, color: B_COLOR }];
}

function plotY(plot: ChartPlot, v: number): number {
  return plot.bottom - ((v - plot.min) / plot.span) * (plot.bottom - plot.top);
}

function plotX(plot: ChartPlot, relativeTime: number): number {
  return plot.left + ((relativeTime + plot.windowSeconds) / (plot.windowSeconds * 2)) * (plot.right - plot.left);
}

function drawBands(plot: ChartPlot, bands: readonly ChartBand[], single: boolean) {
  const { ctx, windowSeconds } = plot;
  for (const band of bands) {
    const from = Math.max(-windowSeconds, band.start - plot.time);
    const to = Math.min(windowSeconds, band.end - plot.time);
    if (to <= from) continue;
    const x1 = plotX(plot, from);
    const x2 = plotX(plot, to);
    ctx.save();
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = band.side === "b" ? B_COLOR : !single ? A_COLOR : "var(--app-accent)";
    ctx.fillRect(x1, plot.top, Math.max(1, x2 - x1), plot.bottom - plot.top);
    ctx.restore();
  }
}

function drawCenterLine(plot: ChartPlot) {
  const { ctx } = plot;
  const middle = (plot.left + plot.right) / 2;
  ctx.strokeStyle = "var(--app-border)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(middle, plot.top);
  ctx.lineTo(middle, plot.bottom);
  ctx.stroke();
}

function closeFill(fill: Path2D | null, x: number, zeroY: number) {
  fill?.lineTo(x, zeroY);
  fill?.closePath();
}

interface TraceRun { active: boolean; lastX: number }

function appendTracePoint(plot: ChartPlot, run: TraceRun, x: number, v: number, stepFrom: number | null, deltaFill: Path2D | null, zeroY: number) {
  const { ctx } = plot;
  if (!run.active) {
    ctx.moveTo(x, plotY(plot, v));
    deltaFill?.moveTo(x, zeroY);
    run.active = true;
  } else {
    if (stepFrom !== null) ctx.lineTo(x, plotY(plot, stepFrom));
    ctx.lineTo(x, plotY(plot, v));
  }
  deltaFill?.lineTo(x, plotY(plot, v));
  run.lastX = x;
}

function endTraceRun(run: TraceRun, deltaFill: Path2D | null, zeroY: number) {
  if (run.active) closeFill(deltaFill, run.lastX, zeroY);
  run.active = false;
}

function traceSeries(plot: ChartPlot, serie: ChartSeries, points: readonly WindowPoint[], channel: SpectateChannel, read: ChannelReader, deltaFill: Path2D | null, zeroY: number) {
  const pick = (point: WindowPoint) => (serie.side === "a" ? point.a : point.b);
  const stepped = channel.id === "inputs.gear";
  const run: TraceRun = { active: false, lastX: plot.left };
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    const v = read(pick(p), channel, serie.side, serie.component.key);
    if (v === null) {
      endTraceRun(run, deltaFill, zeroY);
      continue;
    }
    const previous = stepped && i > 0 ? read(pick(points[i - 1]!), channel, serie.side, serie.component.key) : null;
    appendTracePoint(plot, run, plotX(plot, p.time - plot.time), v, previous, deltaFill, zeroY);
  }
  endTraceRun(run, deltaFill, zeroY);
}

// Clip the same trace at zero so crossings change color precisely.
function strokeDeltaRegions(plot: ChartPlot, deltaFill: Path2D, zeroY: number) {
  const { ctx } = plot;
  for (const [index, deltaColor] of DELTA_COLOR_VARS.entries()) {
    ctx.save();
    const clipTop = index === 0 ? zeroY : plot.top;
    const clipBottom = index === 0 ? plot.bottom : zeroY;
    const region = new Path2D();
    region.rect(plot.left, clipTop, plot.right - plot.left, clipBottom - clipTop);
    ctx.clip(region);
    ctx.strokeStyle = deltaColor;
    ctx.stroke();
    ctx.fillStyle = `color-mix(in srgb, ${deltaColor} 20%, transparent)`;
    ctx.fill(deltaFill);
    ctx.restore();
  }
}

function drawSeries(plot: ChartPlot, serie: ChartSeries, points: readonly WindowPoint[], channel: SpectateChannel, read: ChannelReader) {
  const { ctx } = plot;
  ctx.strokeStyle = serie.color;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  const deltaFill = channel.derived === "delta" ? new Path2D() : null;
  const zeroY = Math.max(plot.top, Math.min(plot.bottom, plotY(plot, 0)));
  traceSeries(plot, serie, points, channel, read, deltaFill, zeroY);
  if (deltaFill) strokeDeltaRegions(plot, deltaFill, zeroY);
  else ctx.stroke();
}

function drawTarget(plot: ChartPlot, points: readonly WindowPoint[], target: TargetSpeed) {
  const { ctx } = plot;
  ctx.strokeStyle = TARGET_COLOR;
  ctx.lineWidth = 1.4;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  let drawing = false;
  for (const p of points) {
    const v = target(p.a);
    if (v === null) { drawing = false; continue; }
    const x = plotX(plot, p.time - plot.time);
    if (drawing) ctx.lineTo(x, plotY(plot, v));
    else { ctx.moveTo(x, plotY(plot, v)); drawing = true; }
  }
  ctx.stroke();
  ctx.setLineDash([]);
}

type ChartBand = CornerTimeBand & { side: "a" | "b" };
function ChartRow({
  channel,
  windowSeconds,
  controller,
  snapshot,
  convert,
  single = false,
  groupComponents = false,
  targetSpeed = null,
  bands,
}: {
  channel: SpectateChannel;
  windowSeconds: 5 | 10;
  controller: SpectateController;
  snapshot: SpectateSnapshot;
  convert: (id: string, value: number) => number;
  single?: boolean;
  groupComponents?: boolean;
  targetSpeed?: TargetSpeed | null;
  bands?: readonly ChartBand[];
}) { const { syncCanvasSize } = useReplayHost(); const m = useMessages(); const root = useRef<HTMLDivElement>(null);
const canvas = useRef<HTMLCanvasElement>(null);
const [visible, setVisible] = useState(false);
const [width, setWidth] = useState(0);
const target = single && channel.id === "motion.speed" ? targetSpeed : null;
const speedMinima = useMemo(() => target?.minima((reading) => value(reading, channel, "a")), [target, channel]);
const primaryColor = !single ? A_COLOR : channel.id === "inputs.brake" ? "var(--ch-brake)" : channel.id === "inputs.accel" ? "var(--ch-throttle)" : "var(--app-accent)";
const points = useMemo(() => (visible ? sampleWindow(controller, snapshot, windowSeconds) : []), [visible, controller, windowSeconds, snapshot.time, snapshot.generation, snapshot.positionLock]);
useEffect(() => {
  const node = root.current;
  if (!node) return;
  const resize = new ResizeObserver(() => setWidth(node.clientWidth));
  resize.observe(node);
  return () => resize.disconnect();
}, []);
useEffect(() => {
  const node = root.current;
  if (!node) return;
  const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { root: node.closest("[data-spectate-scroll]") });
  observer.observe(node);
  return () => observer.disconnect();
}, []);
useEffect(() => {
  if (!visible) return;
  const node = canvas.current;
  const host = root.current;
  if (!node || !host) return;
  const width = host.clientWidth;
  const height = 72;
  syncCanvasSize(node, width, height, window.devicePixelRatio || 1, false);
  const ctx = getSemanticCanvasContext(node);
  if (!ctx) return;
  ctx.setTransform(node.width / width, 0, 0, node.height / height, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const series = buildSeries(channel, { groupComponents, single }, primaryColor);
  const vals = [...points.flatMap(({ a, b }) => series.map(({ side, component }) => value(side === "a" ? a : b, channel, side, component.key))), ...(target ? points.map(({ a }) => target(a)) : [])].filter((v): v is number => v !== null);
  const min = vals.length ? Math.min(...vals) : -1;
  const max = vals.length ? Math.max(...vals) : 1;
  const plot: ChartPlot = { ctx, left: 0, right: width - 6, top: 5, bottom: height - 5, min, span: max - min || 1, windowSeconds, time: snapshot.time };
  drawBands(plot, bands ?? [], single);
  drawCenterLine(plot);
  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.left, plot.top, plot.right - plot.left, plot.bottom - plot.top);
  ctx.clip();
  for (const serie of series) drawSeries(plot, serie, points, channel, value);
  if (target) drawTarget(plot, points, target);
  ctx.restore();
}, [visible, points, channel, convert, width, windowSeconds, snapshot.time, groupComponents, single, primaryColor, target, bands]);
const nowA = value(snapshot.a, channel, "a");
const nowB = channel.derived === "delta" ? null : value(snapshot.b, channel, "b");
const label = channel.label + (!groupComponents && channel.components[0]?.label ? ` ${channel.components[0].label}` : "");
const nowComponents = groupComponents ? channel.components.map((component, index) => ({
  component,
  value: value(snapshot.a, channel, "a", component.key),
  color: WHEEL_COLOR_VARS[index]!,
})) : [];
return (
  <div
    ref={root}
    data-channel-id={channel.id}
    data-target-speed-series={target ? "on" : undefined}
    data-speed-minima={speedMinima}
    data-component={groupComponents ? "" : channel.components[0]?.key ?? ""}
    data-component-count={groupComponents ? channel.components.length : 1}
    data-axis-start={-windowSeconds}
    data-axis-end={windowSeconds}
    data-center-time={snapshot.time}
    className="border-t border-app-border py-2"
    aria-label={label}
  >
    <div className="flex items-center justify-between gap-2 text-app-compact text-app-text-secondary">
      <span>{label}</span>
      {target && <span className="text-app-compact" style={{ color: TARGET_COLOR }}>- - {m.racing_line_target_speed()}</span>}
      <span className="text-app-text-dim">{channel.unit}</span>
      <span className="ml-auto flex gap-2 tabular-nums">
        {groupComponents
          ? nowComponents.map(({ component, value: current, color }) => <span key={component.key} data-wheel={component.label} style={{ color }}>{component.label} {format(current)}</span>)
          : <><span style={{ color: channel.derived === "delta" ? nowA === null || nowA === 0 ? "var(--app-text-secondary)" : deltaColor(nowA) : primaryColor }}>{format(nowA)}</span>
            {channel.derived !== "delta" && !single && <span style={{ color: B_COLOR }}>{format(nowB)}</span>}</>}
      </span>
    </div>
    <canvas
      ref={canvas}
      className="block h-[72px] w-full"
      role="img"
      aria-label={groupComponents ? `${label}; ${nowComponents.map(({ component, value: current }) => `${component.label} ${format(current)}`).join(", ")}` : channel.derived === "delta" ? `${label}; A − B ${format(nowA)}` : single ? `${label}; ${format(nowA)}` : `${label}; A ${format(nowA)}, B ${format(nowB)}`}
      data-current-a={format(nowA)}
      data-current-b={single || channel.derived === "delta" ? undefined : format(nowB)}
      title={channel.derived === "delta" || single ? undefined : snapshot.b ? m.spectate_b_sampled_at_time({ time: snapshot.b.time.toFixed(2) }) : m.spectate_b_unavailable()}
    />
  </div>
);
function value(reading: SpectateReading | null, source: SpectateChannel, side: "a" | "b", component = source.components[0]?.key ?? ""): number | null {
  const raw = channelValue(reading, source, component, side);
  return raw === null ? null : source.derived ? raw : convert(source.id, raw);
}
function format(value: number | null): string {
  return value === null || !Number.isFinite(value) ? "—" : value.toFixed(channel.id === "inputs.gear" ? 0 : 2);
} }
function ERSModeChartRow({ windowSeconds, controller, snapshot, single, bands }: { windowSeconds: 5 | 10; controller: SpectateController; snapshot: SpectateSnapshot; single?: boolean; bands?: readonly ChartBand[] }) { const m = useMessages(); const root = useRef<HTMLDivElement>(null);
const [visible, setVisible] = useState(false);
const [width, setWidth] = useState(0);
const points = useMemo(() => (visible ? sampleWindow(controller, snapshot, windowSeconds) : []), [visible, controller, windowSeconds, snapshot.time, snapshot.generation, snapshot.positionLock]);
const runsA = useMemo(() => buildERSModeRuns(points, "a"), [points]);
const runsB = useMemo(() => single ? [] : buildERSModeRuns(points, "b"), [points, single]);
const plotWidth = Math.max(0, width - 22);
const scale = plotWidth / (windowSeconds * 2);
useEffect(() => {
  const node = root.current;
  if (!node) return;
  const resize = new ResizeObserver(() => setWidth(node.clientWidth));
  resize.observe(node);
  return () => resize.disconnect();
}, []);
useEffect(() => {
  const node = root.current;
  if (!node) return;
  const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), { root: node.closest("[data-spectate-scroll]") });
  observer.observe(node);
  return () => observer.disconnect();
}, []);
const modeA = readERSDeployMode(snapshot.a);
const modeB = readERSDeployMode(snapshot.b);
return (
  <div ref={root} className="border-t border-app-border py-2" data-channel-id="fuel.ers-deploy-mode">
    <div className="flex items-center justify-between gap-2 text-app-compact text-app-text-secondary">
      <span>{m.f1live_ers_label()}</span>
      <span className="flex gap-2">
        <span style={{ color: single ? "var(--app-accent)" : A_COLOR }}>{single ? "" : "A "}{modeA === null ? m.analyse_unavailable() : m[ERS_DEPLOY_MODES[modeA].label]()}</span>
        {!single && <span style={{ color: B_COLOR }}>B {modeB === null ? m.analyse_unavailable() : m[ERS_DEPLOY_MODES[modeB].label]()}</span>}
      </span>
    </div>
    <svg className="block h-[72px] w-full" viewBox={`0 0 ${Math.max(1, width)} 72`} role="img" aria-label={single ? `${m.f1live_ers_label()}; ${modeA === null ? m.analyse_unavailable() : m[ERS_DEPLOY_MODES[modeA].label]()}` : `${m.f1live_ers_label()}; A ${modeA === null ? m.analyse_unavailable() : m[ERS_DEPLOY_MODES[modeA].label]()}, B ${modeB === null ? m.analyse_unavailable() : m[ERS_DEPLOY_MODES[modeB].label]()}`} data-current-a={modeA ?? "unavailable"} data-current-b={single ? undefined : modeB ?? "unavailable"}>
      {!single && <>
        <text x="0" y="21" dominantBaseline="middle" fontSize="10" fill={A_COLOR}>A</text>
        <text x="0" y="49" dominantBaseline="middle" fontSize="10" fill={B_COLOR}>B</text>
      </>}
      <svg x="16" width={plotWidth} height="72" overflow="hidden" aria-hidden="true">
        <g transform={`translate(${-(snapshot.time - windowSeconds) * scale}, 0)`}>
          {bands?.map((band, index) => {
            const start = Math.max(snapshot.time - windowSeconds, band.start);
            const end = Math.min(snapshot.time + windowSeconds, band.end);
            if (end <= start) return null;
            return <rect key={"band-" + index} x={start * scale} y={single ? 8 : band.side === "a" ? 8 : 36} width={(end - start) * scale} height={single ? 54 : 24}
              fill={band.side === "b" ? B_COLOR : A_COLOR} opacity="0.16" />;
          })}
          {[runsA, runsB].map((runs, side) => runs.map((run, index) => (
            <rect key={`${side}:${run.mode}:${index}`} data-ers-side={side === 0 ? "a" : "b"} data-ers-mode={run.mode}
              x={run.start * scale} y={side === 0 ? 15 : 43} width={(run.end - run.start) * scale} height="12"
              fill={ERS_DEPLOY_MODES[run.mode]!.color} />
          )))}
        </g>
      </svg>
      <line x1={16 + plotWidth / 2} x2={16 + plotWidth / 2} y1="8" y2="62" stroke="var(--app-border)" strokeWidth="1" />
    </svg>
    <div className="flex flex-wrap gap-x-2 gap-y-1 text-app-micro text-app-text-secondary">
      {ERS_DEPLOY_MODES.map((mode) => (
        <span key={mode.value} className="inline-flex items-center gap-1">
          <i className="size-1.5 rounded-full" style={{ background: mode.color }} />
          {m[mode.label]()}
        </span>
      ))}
    </div>
  </div>
); }


type Messages = ReturnType<typeof useMessages>;
type Units = ReturnType<typeof useUnits>;

function bandAttribute(bands: readonly ChartBand[], side: "a" | "b"): string | undefined {
  return bands.filter((band) => band.side === side).map((band) => band.start.toFixed(3) + "-" + band.end.toFixed(3)).join(";") || undefined;
}

function buildCornerBands(pair: ReplaySession, cornerFocus: CornerFocusController): ChartBand[] {
  if (!cornerFocus.running || !cornerFocus.active) return [];
  const bands: ChartBand[] = [];
  for (const range of cornerFocus.active.rangesBySide.a) {
    const time = distanceRangeToTimeRange(pair.a, range);
    if (time) bands.push({ side: "a", ...time });
  }
  if (pair.b) for (const range of cornerFocus.active.rangesBySide.b) {
    const time = distanceRangeToTimeRange(pair.b, range);
    if (time) bands.push({ side: "b", ...time });
  }
  return bands;
}

function convertChannelValue(units: Units, id: string, value: number): number {
  if (id === "motion.speed") return units.speed(value);
  const unit = getTelemetryVariable(id).canonicalUnit;
  if (unit === "°C" || unit === "C") return units.temp(value);
  return value;
}

const DERIVED_LABELS: Record<string, (m: Messages) => string> = {
  "g-force": (m) => m.spectate_g_force(),
  balance: (m) => m.spectate_balance(),
  grip: (m) => m.spectate_grip_demand(),
  "compression-bias": (m) => m.analyse_suspension_compression_bias(),
  "wear-rate": (m) => m.analyse_wheels_wear_s(),
  delta: (m) => m.spectate_time_delta(),
};

function hasChannelData(pair: ReplaySession, channel: SpectateChannel): boolean {
  if (channel.derived === "delta") return pair.b !== null;
  return [pair.a, ...(pair.b ? [pair.b] : [])].some((lap, sideIndex) =>
    lap.samples.some((sample) =>
      channel.components.some((component) => channelValue(
        { time: sample.time, distance: sample.distance, pose: null, values: sample.values },
        channel,
        component.key,
        sideIndex === 0 ? "a" : "b",
      ) !== null),
    ),
  );
}

function channelUnit(channel: SpectateChannel, units: Units): string {
  if (channel.id === "motion.speed") return units.speedLabel;
  return channel.unit === "°C" || channel.unit === "C" ? units.tempLabel : channel.unit;
}

function componentLabel(channel: SpectateChannel, component: SpectateChannel["components"][number], m: Messages): string {
  if (channel.derived !== "compression-bias") return component.label;
  return component.key === "front" ? m.analyse_suspension_front() : m.analyse_suspension_left();
}

function buildPanelChannels(pair: ReplaySession, units: Units, m: Messages) {
  return buildSpectateChannels(pair)
    .filter((channel) => hasChannelData(pair, channel))
    .flatMap((channel) => {
      const groupWheels = !pair.b && isFourWheelChannel(channel);
      const components = groupWheels ? [null] : channel.components;
      return components.map((component) => ({
        ...channel,
        label: DERIVED_LABELS[channel.derived ?? ""]?.(m) ?? channel.label,
        unit: channelUnit(channel, units),
        components: component ? [{ ...component, label: componentLabel(channel, component, m) }] : channel.components,
      }));
    })
    .sort((a, b) => Number(b.derived === "delta") - Number(a.derived === "delta"));
}

function nextTabIndex(key: string, index: number, count: number): number {
  if (key === "ArrowRight") return (index + 1) % count;
  if (key === "ArrowLeft") return (index + count - 1) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return -1;
}

function CategoryTabs({ tabs, active, onSelect, m }: { tabs: readonly Category[]; active: Category | undefined; onSelect: (category: Category) => void; m: Messages }) {
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = nextTabIndex(event.key, active ? tabs.indexOf(active) : -1, tabs.length);
    if (next < 0) return;
    event.preventDefault();
    onSelect(tabs[next]!);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div role="tablist" aria-label={m.label_category()} className="flex gap-1 overflow-x-auto px-3 pt-3 pb-2">
      {tabs.map((item) => (
        <button key={item} type="button" role="tab" aria-selected={active === item} tabIndex={active === item ? 0 : -1}
          id={`spectate-category-${item}`} aria-controls="spectate-telemetry-channels"
          onClick={() => onSelect(item)} onKeyDown={onKeyDown}
          className={`shrink-0 rounded px-2 py-1 text-app-micro ${active === item ? "bg-app-accent text-app-on-filled" : "text-app-text-secondary"}`}>
          {m[CATEGORY_LABELS[item]]()}
        </button>
      ))}
    </div>
  );
}

function hasERSData(pair: ReplaySession): boolean {
  return [pair.a, ...(pair.b ? [pair.b] : [])].some((lap) => lap.samples.some((sample) => readERSDeployMode(sample) !== null));
}

function usePersistedWindowSeconds() {
  const state = useState<5 | 10>(readWindowSeconds);
  const seconds = state[0];
  useEffect(() => {
    try { localStorage.setItem(WINDOW_STORAGE_KEY, String(seconds)); } catch { /* storage unavailable */ }
  }, [seconds]);
  return state;
}

function usePersonalTargetSpeed(pair: ReplaySession, units: Units): TargetSpeed | null {
  const { usePersonalRacingLine, useLapRacingLine } = useReplayHost();
  const personalLap = !pair.b && !("kind" in pair.comparison.lapA) && (RACING_LINE_GAMES as readonly string[]).includes(pair.gameId) ? pair.comparison.lapA : null;
  const personalQuery = usePersonalRacingLine(pair.gameId, personalLap?.trackId, personalLap?.carId);
  const lapLineQuery = useLapRacingLine(pair.gameId, personalLap?.id, personalQuery.data?.status === "ready" ? personalQuery.data.basis.lapSetHash : undefined);
  return useMemo(() => buildTargetSpeed(pair, personalQuery.data, lapLineQuery.data, units.speed), [pair, personalQuery.data, lapLineQuery.data, units.speed]);
}

function WindowSelect({ target, value, onChange, format, label }: { target: HTMLDivElement; value: 5 | 10; onChange: (seconds: 5 | 10) => void; format: (seconds: number) => string; label: string }) {
  return createPortal(
    <select
      aria-label={label}
      className="rounded-sm border border-app-border-input bg-app-surface px-1.5 py-1 text-app-text"
      value={value}
      onChange={(event) => onChange(event.target.value === "5" ? 5 : 10)}
    >
      {([5, 10] as const).map((seconds) => (
        <option key={seconds} value={seconds}>±{format(seconds)}</option>
      ))}
    </select>,
    target,
  );
}

export function SpectateTelemetryPanel({ pair, controller, headerTarget, cornerFocus }: { pair: ReplaySession; controller: SpectateController; headerTarget: HTMLDivElement | null; cornerFocus: CornerFocusController }) { const { getLocale } = useReplayHost(); const m = useMessages(); const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
const units = useUnits(pair.gameId);
const targetSpeed = usePersonalTargetSpeed(pair, units);
const cornerBands = useMemo(() => buildCornerBands(pair, cornerFocus), [cornerFocus.active, cornerFocus.running, pair.a, pair.b]);
const channels = useMemo(
  () => buildPanelChannels(pair, units, m),
  [pair, units.speedLabel, units.tempLabel],
);
const [windowSeconds, setWindowSeconds] = usePersistedWindowSeconds();
const [category, setCategory] = useState<Category>("inputs");
const hasERSModeData = useMemo(() => hasERSData(pair), [pair]);
const categorized = useMemo(() => channels.filter((channel) => channel.derived !== "delta").map((channel) => ({ channel, category: classify(channel) })), [channels]);
const presentCategories = useMemo(() => (["inputs", "motion", "engine", "fuel", "tires", "suspension", "brakes", "other"] as const)
  .filter((item) => categorized.some(({ category: itemCategory }) => itemCategory === item) || (item === "fuel" && hasERSModeData)), [categorized, hasERSModeData]);
useEffect(() => setCategory("inputs"), [pair.gameId, pair.comparison.lapA.id, pair.comparison.lapB?.id]);
const tabs = presentCategories;
const activeCategory = tabs.includes(category) ? category : tabs[0];

const locale = getLocale();
const formatSeconds = useMemo(() => new Intl.NumberFormat(locale, { style: "unit", unit: "second", unitDisplay: "narrow", maximumFractionDigits: 0 }).format, [locale]);
const scroll = useRef<HTMLDivElement>(null);
const convert = (id: string, value: number) => convertChannelValue(units, id, value);
return (
  <div className="h-full w-full min-h-0 min-w-0 flex-1 flex flex-col bg-app-bg"
    data-corner-focusing={cornerBands.length > 0 ? "true" : undefined}
    data-corner-bands-a={bandAttribute(cornerBands, "a")}
    data-corner-bands-b={bandAttribute(cornerBands, "b")}>
    {headerTarget && <WindowSelect target={headerTarget} value={windowSeconds} onChange={setWindowSeconds} format={formatSeconds} label={m.review_range()} />}
    {tabs.length > 0 && <CategoryTabs tabs={tabs} active={activeCategory} onSelect={setCategory} m={m} />}
    <div className="flex justify-between px-4 pb-2 text-app-micro text-app-text-muted">
      <span>{formatSeconds(-windowSeconds)}</span>
      <span>{m.spectate_window_current()}</span>
      <span>+{formatSeconds(windowSeconds)}</span>
    </div>
    <div ref={scroll} id="spectate-telemetry-channels" role="tabpanel" aria-labelledby={activeCategory ? `spectate-category-${activeCategory}` : undefined} aria-label={activeCategory ? undefined : m.spectate_telemetry()} data-spectate-scroll className="min-h-0 flex-1 overflow-y-auto px-4">
      <div className="sticky top-0 z-10 bg-app-bg">
        {channels.filter((channel) => channel.derived === "delta").map((channel) => (
          <ChartRow key={channel.id} channel={channel} windowSeconds={windowSeconds} controller={controller} snapshot={snapshot} convert={convert} single={!pair.b} bands={cornerBands} />
        ))}
      </div>
      {activeCategory === "fuel" && hasERSModeData && <ERSModeChartRow windowSeconds={windowSeconds} controller={controller} snapshot={snapshot} single={!pair.b} bands={cornerBands} />}
      {categorized.filter(({ category: item }) => item === activeCategory).map(({ channel }) => (
        <ChartRow key={`${channel.id}:${channel.components[0]?.key}`} channel={channel} windowSeconds={windowSeconds} controller={controller} snapshot={snapshot} convert={convert}
          single={!pair.b} groupComponents={!pair.b && isFourWheelChannel(channel)} targetSpeed={targetSpeed} bands={cornerBands} />
      ))}
    </div>
  </div>
); }
