import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { OverlayHostMonitor, OverlayPlacement, OverlayUnit } from "../../contracts/layout";
import { useOverlayData } from "../hooks/useOverlayData";
import {
  PREVIEW_GAP,
  displayRect,
  monitorForPlacement,
  moveRect,
  previewScales,
  resizeRectBottomRight,
  storedMonitorId,
  type PreviewRect,
} from "../lib/overlay-layout-preview";
import { overlayWidgetCopy } from "./overlay-widget-copy";
import { StreamOverlay } from "./StreamOverlay";
import { m } from "@raceiq/client-platform/messages";
import { Tabs, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";

const FALLBACK_CONTAINER_WIDTH = 960;
const ARROW_DELTAS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export interface PreviewBoundsPatch {
  monitor: string | null;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface DragState {
  id: string;
  mode: "move" | "resize";
  pointerId: number;
  startX: number;
  startY: number;
  origin: PreviewRect;
  monitor: OverlayHostMonitor;
  scale: number;
  live: PreviewRect;
}

interface Props {
  placements: readonly OverlayPlacement[];
  monitors: readonly OverlayHostMonitor[];
  unit: OverlayUnit;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCommit: (id: string, bounds: PreviewBoundsPatch) => void;
}

function PreviewWidget({ placement, unit, rect, scale }: { placement: OverlayPlacement; unit: OverlayUnit; rect: PreviewRect; scale: number }) {
  const config = { widget: placement.widget, unit, opacity: placement.opacity };
  const data = useOverlayData(config);
  const dpr = window.devicePixelRatio || 1;
  return <div aria-hidden="true" className="pointer-events-none absolute left-0 top-0 origin-top-left"
    style={{ width: rect.width / dpr, height: rect.height / dpr, transform: `scale(${scale * dpr})` }}>
    <StreamOverlay config={config} data={data} sample={data.status !== "live"} reference={placement.reference} mapZoom={placement.mapZoom ?? "full"} mapZoomLevel={placement.mapZoomLevel} />
  </div>;
}

function useContainerWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, width: width > 0 ? width : FALLBACK_CONTAINER_WIDTH };
}

export function OverlayLayoutPreview({ placements, monitors, unit, selectedId, onSelect, onCommit }: Props) {
  const { ref, width } = useContainerWidth();
  const [drag, setDrag] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);
  useEffect(() => { dragRef.current = drag; }, [drag]);
  const [activeMonitorId, setActiveMonitorId] = useState<string | null>(null);
  const selectedPlacement = placements.find((placement) => placement.id === selectedId);
  const selectedMonitorId = selectedPlacement ? monitorForPlacement(selectedPlacement, monitors).id : null;
  useEffect(() => { if (selectedMonitorId) setActiveMonitorId(selectedMonitorId); }, [selectedId, selectedMonitorId]);
  const activeIndex = Math.max(0, monitors.findIndex((monitor) => monitor.id === activeMonitorId));
  const visibleMonitors = monitors.length > 1 ? [monitors[activeIndex]] : monitors;
  const scales = previewScales(visibleMonitors, width);

  function begin(event: PointerEvent<HTMLElement>, placement: OverlayPlacement, mode: DragState["mode"], monitor: OverlayHostMonitor, scale: number) {
    if (event.button !== 0) return;
    event.stopPropagation();
    onSelect(placement.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    const origin = displayRect(placement, monitor);
    const next: DragState = { id: placement.id, mode, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, origin, monitor, scale, live: origin };
    dragRef.current = next;
    setDrag(next);
  }

  function track(event: PointerEvent<HTMLElement>) {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const dx = (event.clientX - current.startX) / current.scale;
    const dy = (event.clientY - current.startY) / current.scale;
    const live = current.mode === "move" ? moveRect(current.origin, dx, dy, current.monitor) : resizeRectBottomRight(current.origin, dx, dy, current.monitor);
    const next = { ...current, live };
    dragRef.current = next;
    setDrag(next);
  }

  function finish(event: PointerEvent<HTMLElement>, cancelled: boolean) {
    const current = dragRef.current;
    if (!current || current.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDrag(null);
    const { live, origin } = current;
    const moved = live.x !== origin.x || live.y !== origin.y || live.width !== origin.width || live.height !== origin.height;
    if (!cancelled && moved) onCommit(current.id, { monitor: storedMonitorId(current.monitor), ...live });
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>, placement: OverlayPlacement, monitor: OverlayHostMonitor, scale: number) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onSelect(placement.id);
      return;
    }
    const delta = ARROW_DELTAS[event.key];
    if (!delta) return;
    event.preventDefault();
    onSelect(placement.id);
    const step = Math.max(1, Math.round(1 / scale)) * (event.shiftKey ? 10 : 1);
    const next = moveRect(displayRect(placement, monitor), delta[0] * step, delta[1] * step, monitor);
    onCommit(placement.id, { monitor: storedMonitorId(monitor), ...next });
  }

  return <div className="space-y-2">
    {monitors.length > 1 && <Tabs value={monitors[activeIndex].id} onValueChange={(value) => setActiveMonitorId(String(value))}>
      <TabsList variant="pills">
        {monitors.map((monitor, index) => <TabsTrigger key={monitor.id} value={monitor.id} variant="pills">{m.overlays_streaming_editor_screen_tab({ n: index + 1 })}</TabsTrigger>)}
      </TabsList>
    </Tabs>}
    <div ref={ref} role="group" aria-label={m.overlays_streaming_editor_preview_label()} className="flex flex-wrap items-start" style={{ gap: PREVIEW_GAP }}>
    {visibleMonitors.map((monitor, visibleIndex) => {
      const scale = scales[visibleIndex];
      const index = monitors.indexOf(monitor);
      const onMonitor = placements.filter((placement) => monitorForPlacement(placement, monitors) === monitor);
      return <div key={monitor.id} className="space-y-1">
        <p className="flex items-center gap-2 text-xs text-app-text-muted">
          <span>{m.overlays_streaming_editor_monitor_caption({ n: index + 1, width: monitor.width, height: monitor.height })}</span>
          {monitor.primary && <span className="rounded border border-app-border px-1 text-[10px] uppercase tracking-wide">{m.overlays_streaming_editor_monitor_primary()}</span>}
        </p>
        <div className="relative overflow-hidden rounded-md border border-app-border bg-app-bg" style={{ width: Math.round(monitor.width * scale), height: Math.round(monitor.height * scale) }}>
          {onMonitor.map((placement) => {
            const title = overlayWidgetCopy(placement.widget).title;
            const selected = placement.id === selectedId;
            const rect = drag?.id === placement.id ? drag.live : displayRect(placement, monitor);
            return <div key={placement.id} role="button" tabIndex={0} aria-label={title} aria-pressed={selected}
              onPointerDown={(event) => begin(event, placement, "move", monitor, scale)} onPointerMove={track}
              onPointerUp={(event) => finish(event, false)} onPointerCancel={(event) => finish(event, true)}
              onKeyDown={(event) => onKeyDown(event, placement, monitor, scale)}
              className={`absolute box-border cursor-move touch-none select-none overflow-hidden border bg-app-surface text-[11px] font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent ${selected ? "z-10 border-app-accent ring-2 ring-app-accent/40" : "border-app-border hover:border-app-accent/60"} ${placement.enabled ? "" : "border-dashed opacity-40"}`}
              style={{ left: rect.x * scale, top: rect.y * scale, width: Math.max(1, rect.width * scale), height: Math.max(1, rect.height * scale) }}>
              <PreviewWidget placement={placement} unit={unit} rect={rect} scale={scale} />
              <span className="absolute left-0.5 top-0.5 max-w-[calc(100%-4px)] truncate rounded-sm bg-app-surface/90 px-1 text-[10px]">{title}</span>
              {selected && <span aria-hidden="true" className="absolute bottom-0 right-0 size-3 cursor-nwse-resize rounded-tl-sm bg-app-accent"
                onPointerDown={(event) => begin(event, placement, "resize", monitor, scale)} onPointerMove={track}
                onPointerUp={(event) => finish(event, false)} onPointerCancel={(event) => finish(event, true)} />}
            </div>;
          })}
        </div>
      </div>;
    })}
    </div>
  </div>;
}
