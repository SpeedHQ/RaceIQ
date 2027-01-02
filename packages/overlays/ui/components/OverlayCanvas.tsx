import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type PointerEvent } from "react";
import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { DEFAULT_MENU_WINDOW_SIZE, OVERLAY_MAX_OPACITY, OVERLAY_MIN_OPACITY, hasTrackMapZoom, type OverlayPlacement, type TrackMapZoom } from "../../contracts/layout";
import { useVisibleExperimentRun } from "../hooks/useExperimentPanel";
import { useOverlayData } from "../hooks/useOverlayData";
import { useOverlayHost } from "../hooks/useOverlayHost";
import { useDisplayedOverlayDocument, useOverlayLayoutDraft } from "../hooks/useOverlayLayout";
import { boundsFromRect, centerRect, placementRect, rectJoins, resizeRect, snapRect, type CanvasMonitor, type CanvasRect, type RectJoins, type ResizeEdges, type SnapGuide } from "../lib/overlay-canvas";
import { bringPlacementToFront, removePlacement, setPlacementMapZoom, setPlacementMapZoomLevel, setPlacementMenuWindow, updatePlacement, updatePlacements } from "../lib/overlay-layout-edit";
import { OverlayEditToolbar } from "./OverlayEditToolbar";
import { OverlayMenu } from "./OverlayMenu";
import { MenuButton } from "./widgets/MenuWidget";
import { overlayWidgetCopy } from "./overlay-widget-copy";
import { StreamOverlay } from "./StreamOverlay";
import { TrackMapZoomSelect } from "./TrackMapZoomSelect";
import { m } from "@raceiq/client-platform/messages";
import { ContextMenu } from "@raceiq/client-ui/DropdownMenu";
import { client } from "../rpc";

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
  group: boolean;
  moved: boolean;
}

function postMenuOpen(open: boolean) {
  void client.api.overlays.menu.$post({ json: { open } }).catch(() => undefined);
}

interface GroupControls {
  selected: boolean;
  count: number;
  previewRect?: CanvasRect;
  onSelect: () => void;
  onToggle: () => void;
  onPreview: (dx: number, dy: number, snap: boolean) => SnapGuide[];
  onCommit: (dx: number, dy: number, snap: boolean) => void;
  onCancel: () => void;
}

function PlacementBox({ placement, unit, base, snapTargets, joins, dpr, editing, monitors, windowTitle, groupControls, onCommit, onDisable, onDelete, onOpenMenu, onBringToFront, onOpacity, onMapZoom, onMapZoomLevel }: {
  placement: OverlayPlacement;
  windowTitle?: string;
  unit: "metric" | "imperial";
  base: CanvasRect;
  snapTargets: readonly CanvasRect[];
  joins?: RectJoins;
  dpr: number;
  editing: boolean;
  monitors: readonly CanvasMonitor[];
  groupControls?: GroupControls;
  onCommit: (bounds: Bounds) => void;
  onDisable: () => void;
  onDelete: () => void;
  onOpenMenu: () => void;
  onBringToFront?: () => void;
  onOpacity?: (opacity: number) => void;
  onMapZoom?: (zoom: TrackMapZoom) => void;
  onMapZoomLevel?: (level: number) => void;
}) {
  const config = { widget: placement.widget, unit, opacity: placement.opacity };
  const data = useOverlayData(config);
  const title = windowTitle ?? overlayWidgetCopy(placement.widget).title;
  const experimentActions = useFeatureFlag("experimentOverlayActions");
  const experiment = useVisibleExperimentRun();
  const isExperiment = placement.widget === "experiment";
  const sample = editing && (isExperiment ? !experiment : data.status !== "live");
  const [preview, setPreview] = useState<CanvasRect | null>(null);
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const gesture = useRef<Gesture | null>(null);
  const rect = preview ?? groupControls?.previewRect ?? base;
  const inGroup = groupControls?.selected === true && groupControls.count > 1;

  function commit(next: CanvasRect) {
    const bounds = boundsFromRect(next, monitors);
    if (bounds && !sameBounds(placement, bounds)) onCommit(bounds);
  }

  function begin(mode: Gesture["mode"], event: PointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { mode, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, start: base, group: mode === "move" && inGroup, moved: false };
  }
  function beginMove(event: PointerEvent<HTMLElement>) {
    if (groupControls && event.button === 0) {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        event.stopPropagation();
        groupControls.onToggle();
        return;
      }
      if (!groupControls.selected) groupControls.onSelect();
    }
    begin("move", event);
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
  function groupDelta(event: PointerEvent<HTMLElement>) {
    const active = gesture.current;
    if (!active?.group || active.pointerId !== event.pointerId) return null;
    return { dx: (event.clientX - active.startX) * dpr, dy: (event.clientY - active.startY) * dpr, active };
  }
  function move(event: PointerEvent<HTMLElement>) {
    const delta = groupDelta(event);
    if (delta && groupControls) {
      if (delta.dx !== 0 || delta.dy !== 0) delta.active.moved = true;
      setGuides(groupControls.onPreview(delta.dx, delta.dy, !event.altKey));
      return;
    }
    const next = nextRect(event);
    if (!next) return;
    setPreview(next.rect);
    setGuides(next.guides);
  }
  function end(event: PointerEvent<HTMLElement>) {
    const delta = groupDelta(event);
    if (delta && groupControls) {
      gesture.current = null;
      setGuides([]);
      groupControls.onCancel();
      if (event.type !== "pointerup") return;
      if (delta.active.moved || delta.dx !== 0 || delta.dy !== 0) groupControls.onCommit(delta.dx, delta.dy, !event.altKey);
      else groupControls.onSelect();
      return;
    }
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
    if (inGroup && groupControls) groupControls.onCommit(delta[0] * dpr, delta[1] * dpr, false);
    else commit({ ...base, x: base.x + delta[0], y: base.y + delta[1] });
  }

  if (!editing && data.status !== "live" && placement.widget !== "menu" && !isExperiment) return null;
  if (!editing && isExperiment && !experiment) return null;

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
    <div className={`group/overlay ${editing ? `absolute ${groupControls?.selected ? "z-10 outline outline-2 outline-app-accent ring-4 ring-app-accent/40" : "outline-dashed outline-1 outline-app-accent"}` : "pointer-events-none absolute"}`} style={style}
      data-selected={groupControls?.selected || undefined}
      data-join-top={joins?.top || undefined} data-join-right={joins?.right || undefined}
      data-join-bottom={joins?.bottom || undefined} data-join-left={joins?.left || undefined}>
      {windowTitle !== undefined
        ? <div aria-hidden="true" className="size-full border border-app-border bg-app-surface/40" />
        : placement.widget === "menu" && !editing
          ? <MenuButton onOpen={onOpenMenu} />
          : <StreamOverlay interactive={!editing && experimentActions} config={config} data={data} sample={sample} editing={editing} reference={placement.reference} audibleCountdown={placement.audibleCountdown === true} mapZoom={placement.mapZoom ?? "full"} mapZoomLevel={placement.mapZoomLevel} />}

      {editing ? <>
        <span aria-hidden="true" className="pointer-events-none absolute left-1 top-1 rounded bg-app-surface/90 px-1 text-app-caption font-medium text-app-accent">{sample ? `${title} · ${m.streaming_sample_data()}` : title}</span>
        <ContextMenu
          items={[
            { key: "center-x", label: m.overlays_canvas_center_horizontally(), onClick: () => commit(centerRect(base, "x", monitors)) },
            { key: "center-y", label: m.overlays_canvas_center_vertically(), onClick: () => commit(centerRect(base, "y", monitors)) },
            ...(windowTitle === undefined ? [
              { key: "bring-to-front", label: m.overlays_canvas_bring_to_front(), onClick: onBringToFront ?? (() => undefined), disabled: !onBringToFront },
              { key: "disable", label: m.overlays_canvas_disable(), onClick: onDisable },
              { key: "delete", label: m.overlays_canvas_delete(), onClick: onDelete },
            ] : []),
          ]}
          footer={windowTitle === undefined && onOpacity ? <div className="space-y-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="flex justify-between"><span>{m.overlays_canvas_transparency()}</span><span>{Math.round((1 - placement.opacity) * 100)}%</span></span>
              <input type="range" min={1 - OVERLAY_MAX_OPACITY} max={1 - OVERLAY_MIN_OPACITY} step={0.05} value={1 - placement.opacity}
                className="w-full accent-app-accent"
                onChange={(event) => onOpacity(Math.min(OVERLAY_MAX_OPACITY, Math.max(OVERLAY_MIN_OPACITY, Math.round((1 - Number(event.target.value)) * 100) / 100)))}
                onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} />
            </label>
            {hasTrackMapZoom(placement.widget) && onMapZoom && onMapZoomLevel && <div onPointerDown={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
              <TrackMapZoomSelect widgetTitle={title} value={placement.mapZoom} onChange={onMapZoom} level={placement.mapZoomLevel} onLevelChange={onMapZoomLevel} />
            </div>}
          </div> : undefined}
          trigger={<div role="button" tabIndex={0} aria-label={m.overlays_canvas_move({ widget: title })}
            className="absolute inset-0 cursor-move touch-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent"
            onPointerDown={beginMove} onKeyDown={nudge} {...gestureProps} />} />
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

function monitorAt(rect: CanvasRect, monitors: readonly CanvasMonitor[]): CanvasMonitor | undefined {
  const cx = rect.x + rect.width / 2;
  const cy = rect.y + rect.height / 2;
  return monitors.find((monitor) => cx >= monitor.x && cx < monitor.x + monitor.width && cy >= monitor.y && cy < monitor.y + monitor.height)
    ?? monitors.find((monitor) => monitor.primary) ?? monitors[0];
}

function menuWindowRect(placement: OverlayPlacement, monitor: CanvasMonitor, monitors: readonly CanvasMonitor[]): CanvasRect {
  const window = placement.menuWindow ?? {
    ...DEFAULT_MENU_WINDOW_SIZE,
    x: Math.round((monitor.width - DEFAULT_MENU_WINDOW_SIZE.width) / 2),
    y: Math.round((monitor.height - DEFAULT_MENU_WINDOW_SIZE.height) / 2),
  };
  return placementRect({ monitor: monitor.id, ...window }, monitors) ?? { ...window, x: monitor.x + window.x, y: monitor.y + window.y };
}

function initialToolbarPosition(primary: CanvasMonitor | undefined, dpr: number): { x: number; y: number } {
  return primary
    ? { x: (primary.x + primary.width / 2) / dpr - TOOLBAR_WIDTH / 2, y: primary.y / dpr + TOOLBAR_MARGIN }
    : { x: TOOLBAR_MARGIN, y: TOOLBAR_MARGIN };
}

function toolbarHeightLimit(toolbar: { x: number; y: number }, monitors: readonly CanvasMonitor[], primary: CanvasMonitor | undefined, dpr: number): number {
  const toolbarCentreX = (toolbar.x + TOOLBAR_WIDTH / 2) * dpr;
  const toolbarTopY = toolbar.y * dpr;
  const toolbarMonitor = monitors.find((monitor) => toolbarCentreX >= monitor.x && toolbarCentreX < monitor.x + monitor.width
    && toolbarTopY >= monitor.y && toolbarTopY < monitor.y + monitor.height) ?? primary;
  const screenBottom = toolbarMonitor ? Math.min(window.innerHeight, (toolbarMonitor.y + toolbarMonitor.height) / dpr) : window.innerHeight;
  return Math.max(TOOLBAR_MIN_HEIGHT, screenBottom - toolbar.y - TOOLBAR_MARGIN);
}

function useDraggableToolbar(monitors: readonly CanvasMonitor[], dpr: number) {
  const primary = monitors.find((monitor) => monitor.primary) ?? monitors[0];
  const [toolbarPos, setToolbarPos] = useState<{ x: number; y: number } | null>(null);
  const toolbarDrag = useRef<{ pointerId: number; startX: number; startY: number; origin: { x: number; y: number } } | null>(null);
  const toolbar = toolbarPos ?? initialToolbarPosition(primary, dpr);
  const toolbarMaxHeight = toolbarHeightLimit(toolbar, monitors, primary, dpr);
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
  return { primary, toolbar, toolbarMaxHeight, headerProps };
}

export function OverlayCanvas({ monitors }: { monitors: CanvasMonitor[] }) {
  const host = useOverlayHost({ pollMs: 1000 });
  const dpr = useDevicePixelRatio();
  const editing = host.status?.editing === true;
  const displayed = useDisplayedOverlayDocument(editing);
  const draft = useOverlayLayoutDraft(displayed.document);
  const { hasDraft, discard, layout, edit } = draft;
  const [selection, setSelection] = useState<ReadonlySet<string>>(() => new Set());
  const [groupPreview, setGroupPreview] = useState<ReadonlyMap<string, CanvasRect> | null>(null);
  const [menuPlacementId, setMenuPlacementId] = useState<string | null>(null);
  const menuOpenRef = useRef(false);
  menuOpenRef.current = menuPlacementId !== null;

  const setMenuOpen = useCallback((placementId: string | null) => {
    setMenuPlacementId(placementId);
    postMenuOpen(placementId !== null);
  }, []);
  const closeMenu = useCallback(() => setMenuOpen(null), [setMenuOpen]);

  useEffect(() => () => {
    if (menuOpenRef.current) postMenuOpen(false);
  }, []);
  useEffect(() => {
    if (editing) setMenuPlacementId(null);
  }, [editing]);

  useEffect(() => {
    if (!editing && hasDraft) discard();
  }, [editing, hasDraft, discard]);

  useEffect(() => {
    setSelection((current) => {
      if (current.size === 0) return current;
      const live = editing ? new Set(layout.placements.filter((placement) => placement.enabled && current.has(placement.id)).map((placement) => placement.id)) : new Set<string>();
      return live.size === current.size ? current : live;
    });
  }, [editing, layout.placements]);

  useEffect(() => {
    if (selection.size === 0) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setSelection(new Set());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection.size]);

  const { primary, toolbar, toolbarMaxHeight, headerProps } = useDraggableToolbar(monitors, dpr);

  const placed = layout.placements.flatMap((placement) => {
    if (!placement.enabled) return [];
    const base = placementRect(placement, monitors);
    return base ? [{ placement, base }] : [];
  });

  function groupRects(dx: number, dy: number, snap: boolean): { rects: Map<string, CanvasRect>; guides: SnapGuide[] } | null {
    const members = placed.filter(({ placement }) => selection.has(placement.id));
    if (members.length === 0) return null;
    const left = Math.min(...members.map(({ base }) => base.x));
    const top = Math.min(...members.map(({ base }) => base.y));
    const union: CanvasRect = {
      x: left,
      y: top,
      width: Math.max(...members.map(({ base }) => base.x + base.width)) - left,
      height: Math.max(...members.map(({ base }) => base.y + base.height)) - top,
    };
    const raw = { ...union, x: union.x + dx, y: union.y + dy };
    const targets = [...monitors, ...placed.filter(({ placement }) => !selection.has(placement.id)).map(({ base }) => base)];
    const snapped = snap ? snapRect(raw, "move", targets, SNAP_THRESHOLD * dpr) : { rect: raw, guides: [] };
    const shiftX = snapped.rect.x - union.x;
    const shiftY = snapped.rect.y - union.y;
    const rects = new Map(members.map(({ placement, base }) => [placement.id, { ...base, x: base.x + shiftX, y: base.y + shiftY }]));
    return { rects, guides: snapped.guides };
  }
  function commitGroup(dx: number, dy: number, snap: boolean) {
    const result = groupRects(dx, dy, snap);
    if (!result) return;
    const patches: Record<string, Bounds> = {};
    for (const { placement } of placed) {
      const rect = result.rects.get(placement.id);
      const bounds = rect ? boundsFromRect(rect, monitors) : null;
      if (bounds && !sameBounds(placement, bounds)) patches[placement.id] = bounds;
    }
    if (Object.keys(patches).length > 0) edit((current) => updatePlacements(current, patches));
  }

  const menuPlacement = editing ? undefined : placed.find(({ placement }) => placement.id === menuPlacementId);
  const menuMonitor = menuPlacement ? monitorAt(menuPlacement.base, monitors) : undefined;
  const menuRect = menuPlacement && menuMonitor ? menuWindowRect(menuPlacement.placement, menuMonitor, monitors) : undefined;

  return (
    <div className={`fixed inset-0 overflow-hidden bg-transparent ${editing ? "" : "pointer-events-none"}`}>
      {editing ? <div aria-hidden="true" className="absolute inset-0 bg-overlay-scrim" onPointerDown={() => setSelection((current) => current.size === 0 ? current : new Set())} /> : null}
      {placed.map(({ placement, base }) => {
        const neighbours = placed.filter((other) => other.placement.id !== placement.id).map((other) => other.base);
        const snapTargets = [...monitors, ...neighbours];
        const windowMonitor = editing && placement.widget === "menu" ? monitorAt(base, monitors) : undefined;
        const windowBase = windowMonitor ? menuWindowRect(placement, windowMonitor, monitors) : undefined;
        return (
          <Fragment key={placement.id}>
            {windowMonitor && windowBase ? (
              <PlacementBox
                placement={{ ...placement, id: `${placement.id}:window`, monitor: windowMonitor.id, x: windowBase.x - windowMonitor.x, y: windowBase.y - windowMonitor.y, width: windowBase.width, height: windowBase.height }}
                unit={layout.unit} base={windowBase} snapTargets={monitors} dpr={dpr} editing monitors={monitors} windowTitle={m.overlays_menu_title()}
                onCommit={(bounds) => {
                  const origin = monitors.find((monitor) => monitor.id === bounds.monitor) ?? primary;
                  if (!origin) return;
                  edit((current) => setPlacementMenuWindow(current, placement.id, {
                    x: origin.x + bounds.x - windowMonitor.x,
                    y: origin.y + bounds.y - windowMonitor.y,
                    width: bounds.width,
                    height: bounds.height,
                  }));
                }}
                onDisable={() => undefined} onDelete={() => undefined} onOpenMenu={() => undefined} />
            ) : null}
            <PlacementBox placement={placement} unit={layout.unit} base={base} snapTargets={snapTargets} joins={rectJoins(base, neighbours)} dpr={dpr} editing={editing} monitors={monitors}
              groupControls={{
                selected: selection.has(placement.id),
                count: selection.size,
                previewRect: groupPreview?.get(placement.id),
                onSelect: () => setSelection(new Set([placement.id])),
                onToggle: () => setSelection((current) => {
                  const next = new Set(current);
                  if (!next.delete(placement.id)) next.add(placement.id);
                  return next;
                }),
                onPreview: (dx, dy, snap) => {
                  const result = groupRects(dx, dy, snap);
                  setGroupPreview(result?.rects ?? null);
                  return result?.guides ?? [];
                },
                onCommit: commitGroup,
                onCancel: () => setGroupPreview(null),
              }}
              onCommit={(bounds) => edit((current) => updatePlacement(current, placement.id, bounds))}
              onDisable={() => edit((current) => updatePlacement(current, placement.id, { enabled: false }))}
              onDelete={() => edit((current) => removePlacement(current, placement.id))}
              onOpacity={(opacity) => edit((current) => updatePlacement(current, placement.id, { opacity }))}
              onMapZoom={(zoom) => edit((current) => setPlacementMapZoom(current, placement.id, zoom))}
              onMapZoomLevel={(level) => edit((current) => setPlacementMapZoomLevel(current, placement.id, level))}
              onOpenMenu={() => setMenuOpen(placement.id)}
              onBringToFront={placement.id === layout.placements.at(-1)?.id ? undefined : () => edit((current) => bringPlacementToFront(current, placement.id))} />
          </Fragment>
        );
      })}
      {menuRect && menuMonitor ? <OverlayMenu rect={menuRect} monitor={menuMonitor} dpr={dpr} unit={layout.unit} onEdit={() => { closeMenu(); host.setEditing(true); }} onClose={closeMenu} /> : null}
      {editing ? <OverlayEditToolbar draft={draft} loadState={displayed.query.isPending ? "loading" : displayed.query.isError ? "failed" : "loaded"} host={host} style={{ left: toolbar.x, top: toolbar.y }} maxHeight={toolbarMaxHeight} headerProps={headerProps} /> : null}
    </div>
  );
}
