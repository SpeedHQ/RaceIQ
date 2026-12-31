import { m } from "@raceiq/client-platform/messages";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { clampVisibleRange, type ChartRange } from "../lib/chart-range";
import { ChartPlotContext } from "./chart-plot";
import { resolveCssColor, resolveCssFont } from "@raceiq/scene-3d/rendering/css-values";

interface Props {
  data: {
    distance: number[];
    values: number[][];
    labels: string[];
    colors: string[];
  };
  syncKey?: string;
  height?: number;
  title?: string;
  fillColors?: (string | null)[];
  onCursorMove?: (distance: number | null) => void;
  onRangeSelect?: (start: number, end: number) => void;
  visibleRange?: ChartRange | null;
  onZoomOut?: () => void;
}

interface DragSel {
  startPx: number;
  overLeft: number;
  overTop: number;
  overHeight: number;
}

const SYNC_INSTANCES = new Map<string, uPlot.SyncPubSub>();

function getSync(key: string): uPlot.SyncPubSub {
  if (!SYNC_INSTANCES.has(key)) {
    SYNC_INSTANCES.set(key, uPlot.sync(key));
  }
  return SYNC_INSTANCES.get(key)!;
}

export function pixelAlignedCursorBBox(x: number, y: number, size: number): uPlot.BBox {
  const roundedX = Math.round(x);
  const roundedY = Math.round(y);
  return {
    left: roundedX - size / 2,
    top: roundedY - size / 2,
    width: size,
    height: size,
  };
}

const CURSOR_POINT_SIZE = 6;

export function TelemetryChart({ data, syncKey, height = 200, title, fillColors, onCursorMove, onRangeSelect, visibleRange, onZoomOut }: Props) {
  const Plot = useContext(ChartPlotContext);
  const containerRef = useRef<HTMLDivElement>(null);
  const outerRef = useRef<HTMLDivElement>(null);
  const plotRef = useRef<uPlot | null>(null);
  const previousCursorRef = useRef<{ left: number; top: number } | null>(null);
  const onCursorMoveRef = useRef(onCursorMove);
  onCursorMoveRef.current = onCursorMove;
  const cleanupOverlayRef = useRef<(() => void) | null>(null);
  const [cursorIndex, setCursorIndex] = useState<number | null>(null);
  const [dragSel, setDragSel] = useState<DragSel | null>(null);
  const buildOpts = useCallback(
    (width: number): uPlot.Options => {
      const series: uPlot.Series[] = [
        { label: "Distance (m)" },
        ...data.labels.map((label, i) => ({
          label,
          stroke: resolveCssColor(data.colors[i]),
          width: 1.5,
          fill: fillColors?.[i] ? resolveCssColor(fillColors[i]!) : undefined,
        })),
      ];
      const axisStroke = resolveCssColor("var(--app-text-dim)");
      const gridStroke = resolveCssColor("color-mix(in srgb, var(--app-text-dim) 15%, transparent)");
      const tickStroke = resolveCssColor("color-mix(in srgb, var(--app-text-dim) 30%, transparent)");
      const axis = (): uPlot.Axis => ({
        stroke: axisStroke,
        grid: { stroke: gridStroke, width: 1 },
        ticks: { stroke: tickStroke, width: 1 },
        font: resolveCssFont("var(--text-app-compact) var(--font-mono)"),
      });

      const opts: uPlot.Options = {
        width,
        height,
        padding: [4, 4, 0, 4],
        cursor: {
          sync: syncKey
            ? {
                key: syncKey,
                setSeries: true,
              }
            : undefined,
          points: {
            size: CURSOR_POINT_SIZE,
            bbox: (upl: uPlot, seriesIdx: number) => {
              const index = upl.cursor.idxs?.[seriesIdx];
              const xValue = index == null ? undefined : upl.data[0]?.[index];
              const yValue = index == null ? undefined : upl.data[seriesIdx]?.[index];
              const scale = upl.series[seriesIdx]?.scale;
              if (index == null || xValue == null || yValue == null || scale == null || !Number.isFinite(xValue) || !Number.isFinite(yValue)) {
                return { left: -1, top: -1, width: 0, height: 0 };
              }
              const valueX = upl.valToPos(xValue, "x");
              const x = upl.cursor.left ?? valueX;
              const y = upl.valToPos(yValue, scale);
              return Number.isFinite(x) && Number.isFinite(y) ? pixelAlignedCursorBBox(x, y, CURSOR_POINT_SIZE) : { left: -1, top: -1, width: 0, height: 0 };
            },
          },
          drag: { x: true, y: false, setScale: false },
        },
        scales: {
          x: { time: false },
        },
        axes: [axis(), { ...axis(), values: () => [], size: 0, ticks: { show: false } }],
        series,
        hooks: {
          ready: [
            (upl: uPlot) => {
              // Style title and legend via direct DOM (reliable across Tailwind versions)
              const titleEl = upl.root.querySelector(".u-title") as HTMLElement | null;
              if (titleEl) {
                titleEl.style.fontSize = "var(--text-app-caption)";
                titleEl.style.fontWeight = "var(--font-weight-semibold)";
              }

              const legendEl = upl.root.querySelector(".u-legend") as HTMLElement | null;
              if (legendEl) legendEl.style.fontSize = "var(--text-app-caption)";
              const cursorLine = upl.root.querySelector(".u-cursor-x") as HTMLElement | null;
              if (cursorLine) {
                cursorLine.style.borderLeftStyle = "dotted";
                cursorLine.style.borderLeftWidth = "1px";
              }

              // Drag start line overlay
              const over = upl.over;
              let dragging = false;
              let pointerDownClientX: number | null = null;
              let pointerDownPlotX: number | null = null;
              const DRAG_THRESHOLD_PX = 3;

              const getOverOffset = (startPx: number): DragSel | null => {
                const overRect = over.getBoundingClientRect();
                const outerRect = outerRef.current?.getBoundingClientRect();
                if (!outerRect) return null;
                return {
                  startPx,
                  overLeft: overRect.left - outerRect.left,
                  overTop: overRect.top - outerRect.top,
                  overHeight: overRect.height,
                };
              };

              const onDown = (e: PointerEvent) => {
                dragging = true;
                pointerDownClientX = e.clientX;
                pointerDownPlotX = e.offsetX;
                const sel = getOverOffset(e.offsetX);
                if (sel) setDragSel(sel);
              };

              const onUp = (e: PointerEvent) => {
                if (!dragging) return;
                dragging = false;
                setDragSel(null);
                const moved = pointerDownClientX == null ? 0 : Math.abs(e.clientX - pointerDownClientX);
                const startPx = pointerDownPlotX;
                pointerDownClientX = null;
                pointerDownPlotX = null;
                const overRect = over.getBoundingClientRect();
                const endPx = e.clientX - overRect.left;
                const start = startPx == null ? null : upl.posToVal(startPx, "x");
                const end = upl.posToVal(endPx, "x");
                if (moved < DRAG_THRESHOLD_PX) {
                  return;
                }
                if (start != null && end != null && end > start) {
                  onRangeSelect?.(start, end);
                }
              };
              const onDoubleClick = (event: MouseEvent) => {
                event.preventDefault();
                event.stopImmediatePropagation();
                onZoomOut?.();
              };
              over.addEventListener("pointerdown", onDown);
              window.addEventListener("pointerup", onUp);
              over.addEventListener("dblclick", onDoubleClick, true);

              cleanupOverlayRef.current = () => {
                over.removeEventListener("pointerdown", onDown);
                window.removeEventListener("pointerup", onUp);
                over.removeEventListener("dblclick", onDoubleClick, true);
              };
            },
          ],
          setCursor: [
            (upl: uPlot) => {
              const idx = upl.cursor.idx;
              setCursorIndex(idx != null && idx >= 0 && idx < data.distance.length ? idx : null);
              if (idx != null && idx >= 0 && idx < data.distance.length) onCursorMoveRef.current?.(data.distance[idx]);
              else onCursorMoveRef.current?.(null);
            },
          ],
        },
      };
      return opts;
    },
    [data.labels, data.colors, syncKey, height, title, fillColors, data.distance, onRangeSelect, onZoomOut],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const uplotData: uPlot.AlignedData = [data.distance, ...data.values];

    if (syncKey) getSync(syncKey);

    const plot = new Plot(buildOpts(rect.width), uplotData, el);
    plotRef.current = plot;
    const domainMin = data.distance[0];
    const domainMax = data.distance.at(-1);
    if (visibleRange && domainMin != null && domainMax != null) {
      const clampedRange = clampVisibleRange(visibleRange, { min: domainMin, max: domainMax });
      if (clampedRange) plot.setScale("x", clampedRange);
    }
    const cursor = previousCursorRef.current;
    if (cursor && cursor.left <= plot.over.clientWidth && cursor.top <= plot.over.clientHeight) {
      plot.setCursor(cursor);
    }

    return () => {
      const { left, top } = plot.cursor;
      previousCursorRef.current = left != null && top != null && left >= 0 && top >= 0 ? { left, top } : null;
      cleanupOverlayRef.current?.();
      cleanupOverlayRef.current = null;
      plot.destroy();
      plotRef.current = null;
    };
  }, [Plot, buildOpts, data, syncKey, visibleRange]);

  // Resize handler
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (plotRef.current) {
          plotRef.current.setSize({
            width: entry.contentRect.width,
            height,
          });
        }
      }
    });

    observer.observe(el);
    return () => observer.disconnect();
  }, [height]);

  return (
    <div className="w-full">
      {title && (
        <div className="relative flex items-center justify-center px-1 pb-0.5">
          <span className="text-app-caption font-semibold uppercase tracking-wider text-app-text-secondary">{title}</span>
          <span className="absolute right-1 hidden text-app-caption text-app-text-dim @3xl/workspace:inline">{m.chart_zoom_hint()}</span>
        </div>
      )}
      <div ref={outerRef} className="relative w-full">
        <div ref={containerRef} className="w-full" />
        {dragSel && (
          <div
            className="absolute pointer-events-none w-px bg-app-text-secondary/70"
            style={{
              left: dragSel.overLeft + dragSel.startPx,
              top: dragSel.overTop,
              height: dragSel.overHeight,
            }}
          />
        )}
        {cursorIndex != null && data.distance[cursorIndex] != null && (
          <div
            className="pointer-events-none absolute z-10 rounded border border-app-border bg-app-surface-alt/95 px-2 py-1 text-app-caption font-mono tabular-nums shadow"
            style={{
              left: `${((data.distance[cursorIndex] - (data.distance[0] ?? 0)) / Math.max(1e-9, (data.distance.at(-1) ?? 1) - (data.distance[0] ?? 0))) * 100}%`,
              top: 2,
              transform: cursorIndex > data.distance.length / 2 ? "translateX(-105%)" : "translateX(5%)",
            }}
          >
            <div className="text-app-text-dim">{data.distance[cursorIndex].toFixed(1)} m</div>
            {data.values.map((values, index) => (
              <div key={data.labels[index]}>
                <span style={{ color: resolveCssColor(data.colors[index]) }}>{data.labels[index]}:</span> {Number.isFinite(values[cursorIndex]) ? values[cursorIndex].toFixed(2) : "—"}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
