import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
import { useReplayHost } from "../host";
import type { Extent } from "./segment-data";

export const LAP_COLORS = { a: "var(--comparison-lap-a)", b: "var(--comparison-lap-b)" } as const;
export const SINGLE_COLOR = "var(--app-accent)";
export const WHEEL_LABELS = ["FL", "FR", "RL", "RR"] as const;
/** Root of every dock widget: fills its panel, so a column's widgets share the rail's height. */
export const WIDGET_ROOT = "@container flex h-full min-h-0 flex-1 flex-col px-3.5 pb-3 text-app-detail";

export function useMeasuredSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setSize((previous) => previous.width === node.clientWidth && previous.height === node.clientHeight ? previous : { width: node.clientWidth, height: node.clientHeight });
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(node);
    return () => resize.disconnect();
  }, []);
  return [ref, size] as const;
}

export interface Frame { x: number; y: number; width: number; height: number }
export interface Scale { toX: (value: number) => number; toY: (value: number) => number }
export function linearScale(frame: Frame, x: Extent, y: Extent): Scale {
  const spanX = x.max - x.min || 1, spanY = y.max - y.min || 1;
  return {
    toX: (value) => frame.x + (value - x.min) / spanX * frame.width,
    toY: (value) => frame.y + frame.height - (value - y.min) / spanY * frame.height,
  };
}
export function padded(extent: Extent | null, fallback: Extent, pad = 0.05): Extent {
  if (!extent) return fallback;
  const span = extent.max - extent.min || Math.abs(extent.max) || 1;
  return { min: extent.min - span * pad, max: extent.max + span * pad };
}

/** Takes the height its column leaves over, never less than `minHeight`; children fill it. */
export function ChartArea({ minHeight, className = "", children }: { minHeight: number; className?: string; children: ReactNode }) {
  return <div className={`relative min-w-0 flex-1 ${className}`} style={{ minHeight }}><div className="absolute inset-0">{children}</div></div>;
}

export type Draw = (ctx: CanvasRenderingContext2D, width: number, height: number) => void;
/**
 * A base canvas redrawn when `base` changes and an overlay redrawn when `overlay` changes, so cursor moves never repaint every point.
 * Fills its parent, which must have a height of its own (see `ChartArea`).
 */
export function LayeredCanvas({ base, overlay, label, children }: { base: Draw; overlay: Draw; label: string; children?: ReactNode }) {
  const { syncCanvasSize } = useReplayHost();
  const [root, { width, height }] = useMeasuredSize<HTMLDivElement>();
  const baseCanvas = useRef<HTMLCanvasElement>(null), overlayCanvas = useRef<HTMLCanvasElement>(null);
  const paint = (node: HTMLCanvasElement | null, draw: Draw) => {
    if (!node || width <= 0 || height <= 0) return;
    syncCanvasSize(node, width, height, window.devicePixelRatio || 1, false);
    const ctx = getSemanticCanvasContext(node);
    if (!ctx) return;
    ctx.setTransform(node.width / width, 0, 0, node.height / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    draw(ctx, width, height);
  };
  useEffect(() => paint(baseCanvas.current, base), [base, width, height]);
  useEffect(() => paint(overlayCanvas.current, overlay), [overlay, width, height]);
  return <div ref={root} className="relative size-full" role="img" aria-label={label}>
    <canvas ref={baseCanvas} className="absolute inset-0 size-full" />
    <canvas ref={overlayCanvas} className="absolute inset-0 size-full" />
    {children}
  </div>;
}

/** 11px at the default root size, scaled with the user's root font size, in the canvas element's own family. */
export function tickFont(canvas: HTMLCanvasElement): string {
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  return `${Math.round(root * 11 / 16 * 10) / 10}px ${getComputedStyle(canvas).fontFamily || "system-ui"}`;
}
function ticks(extent: Extent, count: number): number[] {
  const raw = (extent.max - extent.min) / count;
  const power = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw) ?? raw;
  const values: number[] = [];
  for (let value = Math.ceil(extent.min / step) * step; value <= extent.max + step * 1e-6; value += step) values.push(Number(value.toPrecision(6)));
  return values;
}
const tickText = (value: number) => Math.abs(value) >= 1000 ? `${Math.round(value / 100) / 10}k` : String(Number(value.toFixed(2)));

export const plotFrame = (width: number, height: number): Frame => ({ x: 34, y: 6, width: Math.max(1, width - 40), height: Math.max(1, height - 30) });

/** Grid, zero lines and axis titles; returns the plot frame inside the margins. */
export function drawAxes(ctx: CanvasRenderingContext2D, width: number, height: number, x: Extent, y: Extent, labels: { x: string; y: string }): Frame {
  const frame = plotFrame(width, height);
  const scale = linearScale(frame, x, y);
  ctx.lineWidth = 1;
  ctx.font = tickFont(ctx.canvas);
  ctx.strokeStyle = "var(--app-border)";
  ctx.fillStyle = "var(--app-text-muted)";
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const value of ticks(x, 4)) {
    const at = Math.round(scale.toX(value)) + 0.5;
    ctx.globalAlpha = value === 0 ? 1 : 0.45;
    ctx.beginPath(); ctx.moveTo(at, frame.y); ctx.lineTo(at, frame.y + frame.height); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillText(tickText(value), at, frame.y + frame.height + 2);
  }
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const value of ticks(y, 4)) {
    const at = Math.round(scale.toY(value)) + 0.5;
    ctx.globalAlpha = value === 0 ? 1 : 0.45;
    ctx.beginPath(); ctx.moveTo(frame.x, at); ctx.lineTo(frame.x + frame.width, at); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillText(tickText(value), frame.x - 3, at);
  }
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(labels.x, frame.x + frame.width / 2, height);
  ctx.save();
  ctx.translate(9, frame.y + frame.height / 2);
  ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = "middle";
  ctx.fillText(labels.y, 0, 0);
  ctx.restore();
  return frame;
}

export function Legend({ items }: { items: readonly { label: string; color: string }[] }) {
  return <div className="flex flex-wrap items-center gap-3 pb-1 text-app-caption text-app-text-muted">
    {items.map((item) => <span key={item.label} className="flex items-center gap-1"><span className="size-2 rounded-sm" style={{ background: item.color }} />{item.label}</span>)}
  </div>;
}

/** The section a widget describes. A dock page names it once in its own header, so widgets on that page drop theirs. */
export function ScopeHeading({ scope }: { scope: string }) {
  return <p data-widget-scope className="truncate pb-1 text-app-detail text-app-text-muted [[data-dock-scoped]_&]:hidden">{scope}</p>;
}
/** Lap A / lap B key; the dock page header carries it for widgets docked on a page. */
export function LapLegend({ compare }: { compare: boolean }) {
  return compare ? <div className="[[data-dock-scoped]_&]:hidden"><Legend items={[{ label: "A", color: LAP_COLORS.a }, { label: "B", color: LAP_COLORS.b }]} /></div> : null;
}
