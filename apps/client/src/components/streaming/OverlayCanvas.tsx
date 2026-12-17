import { useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type PointerEvent } from "react";
import type { OverlayPlacement } from "@raceiq/shared/overlays/layout";
import { useOverlayData } from "@/hooks/useOverlayData";
import { useOverlayHost } from "@/hooks/useOverlayHost";
import { useOverlayLayoutDraft } from "@/hooks/useOverlayLayout";
import { ContextMenu } from "@/components/ui/DropdownMenu";
import { boundsFromRect, centerRect, placementRect, resizeRect, snapRect, type CanvasMonitor, type CanvasRect, type ResizeEdges, type SnapGuide } from "@/lib/overlay-canvas";
import { updatePlacement } from "@/lib/overlay-layout-edit";
import { m } from "@/paraglide/messages";
import { OverlayEditToolbar } from "./OverlayEditToolbar";
import { overlayWidgetCopy } from "./OverlayLayoutEditor";
import { StreamOverlay } from "./StreamOverlay";

/** Smallest size, in physical pixels, a resize gesture previews; the stored value is clamped on commit. */
const MIN_PREVIEW_SIZE = 40;
const TOOLBAR_WIDTH = 380;
const TOOLBAR_MARGIN = 16;
const TOOLBAR_MIN_HEIGHT = 160;
const NUDGE = 1;
const NUDGE_FAST = 10;
/** Snap distance in CSS pixels; scaled by the device pixel ratio into physical pixels. */
const SNAP_THRESHOLD = 8;

function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    const update = () => setRatio(window.devicePixelRatio || 1);
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return ratio;
}

type Bounds = NonNullable<ReturnType<typeof boundsFromRect>>;

function sameBounds(placement: OverlayPlacement, bounds: Bounds): boolean {
  return placement.monitor === bounds.monitor && placement.x === bounds.x && placement.y === bounds.y
    && placement.width === bounds.width && placement.height === bounds.height;
}

const RESIZE_HANDLES: readonly { edges: ResizeEdges; className: string }[] = [
  { edges: { x: 0, y: -1 }, className: "inset-x-2 top-0 h-1.5 cursor-ns-resize" },
  { edges: { x: 0, y: 1 }, className: "inset-x-2 bottom-0 h-1.5 cursor-ns-resize" },
  { edges: { x: -1, y: 0 }, className: "inset-y-2 left-0 w-1.5 cursor-ew-resize" },
  { edges: { x: 1, y: 0 }, className: "inset-y-2 right-0 w-1.5 cursor-ew-resize" },
  { edges: { x: -1, y: -1 }, className: "left-0 top-0 size-3 cursor-nwse-resize rounded-br bg-app-accent" },
  { edges: { x: 1, y: -1 }, className: "right-0 top-0 size-3 cursor-nesw-resize rounded-bl bg-app-accent" },
  { edges: { x: -1, y: 1 }, className: "bottom-0 left-0 size-3 cursor-nesw-resize rounded-tr bg-app-accent" },
];

interface Gesture {
  mode: "move" | ResizeEdges;
  pointerId: number;
  startX: number;
  startY: number;
  start: CanvasRect;
}

function PlacementBox({ placement, unit, base, snapTargets, dpr, editing, monitors, onCommit }: {
  placement: OverlayPlacement;
  unit: "metric" | "imperial";
  base: CanvasRect;
  snapTargets: readonly CanvasRect[];
  dpr: number;
  editing: boolean;
  monitors: readonly CanvasMonitor[];
  onCommit: (bounds: Bounds) => void;
}) {
  const config = { widget: placement.widget, unit, opacity: placement.opacity };
  const data = useOverlayData(config);
  const title = overlayWidgetCopy(placement.widget).title;
  const sample = editing && data.status !== "live";
  const [preview, setPreview] = useState<CanvasRect | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const gesture = useRef<Gesture | null>(null);
  const rect = preview ?? base;

  function commit(next: CanvasRect) {
    const bounds = boundsFromRect(next, monitors);
    if (bounds && !sameBounds(placement, bounds)) onCommit(bounds);
  }

  function begin(mode: Gesture["mode"], event: PointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { mode, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, start: base };
  }
  function nextRect(event: PointerEvent<HTMLElement>): { rect: CanvasRect; guides: SnapGuide[] } | null {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return null;
    const dx = (event.clientX - active.startX) * dpr;
    const dy = (event.clientY - active.startY) * dpr;
    const raw = active.mode === "move"
      ? { ...active.start, x: active.start.x + dx, y: active.start.y + dy }
      : resizeRect(active.start, active.mode, dx, dy, MIN_PREVIEW_SIZE);
    if (event.altKey) return { rect: raw, guides: [] };
    const snapped = snapRect(raw, active.mode, snapTargets, SNAP_THRESHOLD * dpr);
    if (snapped.rect.width < MIN_PREVIEW_SIZE || snapped.rect.height < MIN_PREVIEW_SIZE) return { rect: raw, guides: [] };
    return snapped;
  }
  function move(event: PointerEvent<HTMLElement>) {
    const next = nextRect(event);
    if (!next) return;
    setPreview(next.rect);
    setGuides(next.guides);
  }
  function end(event: PointerEvent<HTMLElement>) {
    const next = nextRect(event);
    gesture.current = null;
    setPreview(null);
    setGuides([]);
    if (next && event.type === "pointerup") commit(next.rect);
  }
  function nudge(event: KeyboardEvent<HTMLElement>) {
    const step = event.shiftKey ? NUDGE_FAST : NUDGE;
    const delta = event.key === "ArrowLeft" ? [-step, 0] : event.key === "ArrowRight" ? [step, 0]
      : event.key === "ArrowUp" ? [0, -step] : event.key === "ArrowDown" ? [0, step] : null;
    if (!delta) return;
    event.preventDefault();
    commit({ ...base, x: base.x + delta[0], y: base.y + delta[1] });
  }

  if (!editing && data.status !== "live") return null;

  const style: CSSProperties = { left: rect.x / dpr, top: rect.y / dpr, width: rect.width / dpr, height: rect.height / dpr };
  const gestureProps: HTMLAttributes<HTMLElement> = { onPointerMove: move, onPointerUp: end, onPointerCancel: end };
  return (
    <>
    {guides.map((guide) => (
      <div key={guide.axis} aria-hidden="true" className="pointer-events-none absolute bg-app-accent"
        style={guide.axis === "x"
          ? { left: guide.position / dpr, top: 0, bottom: 0, width: 1 }
          : { top: guide.position / dpr, left: 0, right: 0, height: 1 }} />
    ))}
    <div className={editing ? "absolute outline-dashed outline-1 outline-app-accent" : "pointer-events-none absolute"} style={style}>
      <StreamOverlay config={config} data={data} sample={sample} reference={placement.reference} audibleCountdown={placement.audibleCountdown === true} />

      {editing ? <>
        <span aria-hidden="true" className="pointer-events-none absolute left-1 top-1 rounded bg-app-surface/90 px-1 text-app-caption font-medium text-app-accent">{sample ? `${title} · ${m.streaming_sample_data()}` : title}</span>
        <ContextMenu
          items={[
            { key: "center-x", label: m.overlays_canvas_center_horizontally(), onClick: () => commit(centerRect(base, "x", monitors)) },
            { key: "center-y", label: m.overlays_canvas_center_vertically(), onClick: () => commit(centerRect(base, "y", monitors)) },
          ]}
          trigger={<div role="button" tabIndex={0} aria-label={m.overlays_canvas_move({ widget: title })}
            className="absolute inset-0 cursor-move touch-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent"
            onPointerDown={(event) => begin("move", event)} onKeyDown={nudge} {...gestureProps} />} />
        {RESIZE_HANDLES.map(({ edges, className }) => (
          <div key={`${edges.x},${edges.y}`} aria-hidden="true" className={`absolute touch-none ${className}`}
            onPointerDown={(event) => begin(edges, event)} {...gestureProps} />
        ))}
        <div role="button" tabIndex={0} aria-label={m.overlays_canvas_resize({ widget: title })}
          className="absolute bottom-0 right-0 size-4 cursor-nwse-resize touch-none rounded-tl bg-app-accent"
          onPointerDown={(event) => begin({ x: 1, y: 1 }, event)} {...gestureProps} />
      </> : null}
    </div>
    </>
  );
}

export function OverlayCanvas({ monitors }: { monitors: CanvasMonitor[] }) {
  const host = useOverlayHost({ pollMs: 1000 });
  const draft = useOverlayLayoutDraft();
  const dpr = useDevicePixelRatio();
  const editing = host.status?.editing === true;
  const { hasDraft, discard, layout, edit } = draft;

  useEffect(() => {
    if (!editing && hasDraft) discard();
  }, [editing, hasDraft, discard]);

  const primary = monitors.find((monitor) => monitor.primary) ?? monitors[0];
  const [toolbarPos, setToolbarPos] = useState<{ x: number; y: number } | null>(null);
  const toolbarDrag = useRef<{ pointerId: number; startX: number; startY: number; origin: { x: number; y: number } } | null>(null);
  const initial = primary
    ? { x: (primary.x + primary.width / 2) / dpr - TOOLBAR_WIDTH / 2, y: primary.y / dpr + TOOLBAR_MARGIN }
    : { x: TOOLBAR_MARGIN, y: TOOLBAR_MARGIN };
  const toolbar = toolbarPos ?? initial;
  const toolbarCentreX = (toolbar.x + TOOLBAR_WIDTH / 2) * dpr;
  const toolbarTopY = toolbar.y * dpr;
  const toolbarMonitor = monitors.find((monitor) => toolbarCentreX >= monitor.x && toolbarCentreX < monitor.x + monitor.width
    && toolbarTopY >= monitor.y && toolbarTopY < monitor.y + monitor.height) ?? primary;
  const screenBottom = toolbarMonitor ? Math.min(window.innerHeight, (toolbarMonitor.y + toolbarMonitor.height) / dpr) : window.innerHeight;
  const toolbarMaxHeight = Math.max(TOOLBAR_MIN_HEIGHT, screenBottom - toolbar.y - TOOLBAR_MARGIN);
  const headerProps: HTMLAttributes<HTMLElement> = {
    className: "cursor-move select-none touch-none",
    onPointerDown: (event) => {
      if (event.button !== 0) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      toolbarDrag.current = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, origin: toolbar };
    },
    onPointerMove: (event) => {
      const active = toolbarDrag.current;
      if (!active || active.pointerId !== event.pointerId) return;
      setToolbarPos({ x: active.origin.x + event.clientX - active.startX, y: active.origin.y + event.clientY - active.startY });
    },
    onPointerUp: () => { toolbarDrag.current = null; },
    onPointerCancel: () => { toolbarDrag.current = null; },
  };

  const placed = layout.placements.flatMap((placement) => {
    if (!placement.enabled) return [];
    const base = placementRect(placement, monitors);
    return base ? [{ placement, base }] : [];
  });

  return (
    <div className={`fixed inset-0 overflow-hidden bg-transparent ${editing ? "" : "pointer-events-none"}`}>
      {editing ? <div aria-hidden="true" className="absolute inset-0 bg-overlay-scrim" /> : null}
      {placed.map(({ placement, base }) => {
        const snapTargets = [...monitors, ...placed.filter((other) => other.placement.id !== placement.id).map((other) => other.base)];
        return <PlacementBox key={placement.id} placement={placement} unit={layout.unit} base={base} snapTargets={snapTargets} dpr={dpr} editing={editing} monitors={monitors}
          onCommit={(bounds) => edit((current) => updatePlacement(current, placement.id, bounds))} />;
      })}
      {editing ? <OverlayEditToolbar draft={draft} host={host} style={{ left: toolbar.x, top: toolbar.y }} maxHeight={toolbarMaxHeight} headerProps={headerProps} /> : null}
    </div>
  );
}
