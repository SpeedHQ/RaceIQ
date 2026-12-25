import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePanelLayout } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";

const DEFAULT_WIDTH = 310;
const MIN_WIDTH = 270;
const MIN_SCENE_WIDTH = 320;
const MIN_STACK_HEIGHT = 96;
function clampWidth(value: number, available: number) {
  const maximum = Math.max(0, available - Math.min(MIN_SCENE_WIDTH, available * 0.5));
  const minimum = Math.min(MIN_WIDTH, maximum);
  return Math.round(Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : DEFAULT_WIDTH)));
}
export interface SpectateWorkspacePanel {
  id: string;
  label: string;
  open: boolean;
  width?: number;
  closedWidth: number;
  toggle: (open: boolean) => void;
  content: ReactNode;
  headerControls?: ReactNode;
  collapseOnNarrow?: boolean;
}
type PanelLayout = ReplayPanelLayout;
const EMPTY_LAYOUT: PanelLayout = { widths: {}, railWidth: null };
interface ResizeDrag {
  pointer: number;
  startX: number;
  railWidth: number;
  widths: Record<string, number>;
  left?: string;
}
interface StackResize {
  pointer: number;
  startY: number;
  upper: string;
  lower: string;
  upperHeight: number;
  lowerHeight: number;
  weight: number;
}
type StackPosition = "above" | "below";
interface TabDrop {
  source: string;
  target: string | null;
  position?: StackPosition;
}

function positiveNumbers(value: unknown): Record<string, number> {
  return value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item === "number" && Number.isFinite(item) && item > 0))
    : {};
}
function parseStacks(value: unknown): string[][] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const stacks: string[][] = [];
  for (const entry of value) {
    if (!Array.isArray(entry)) continue;
    const stack = entry.filter((id): id is string => typeof id === "string" && !seen.has(id));
    for (const id of stack) seen.add(id);
    if (stack.length > 1) stacks.push(stack);
  }
  return stacks;
}
function withoutPanel(stacks: PanelLayout["stacks"], id: string) {
  return (stacks ?? []).map((stack) => stack.filter((item) => item !== id)).filter((stack) => stack.length > 1);
}
function stringList(value: unknown) {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : undefined;
}
/** Accepts the current layout shape and the legacy single telemetry width. */
function parseLayout(stored: unknown, panels: readonly SpectateWorkspacePanel[]): PanelLayout | null {
  if (typeof stored === "number" && Number.isFinite(stored) && stored > 0) {
    const telemetry = panels.find((panel) => panel.collapseOnNarrow);
    return { widths: telemetry ? { [telemetry.id]: stored } : {}, railWidth: null };
  }
  if (!stored || typeof stored !== "object") return null;
  const saved = stored as Partial<Record<keyof PanelLayout, unknown>>;
  return {
    widths: positiveNumbers(saved.widths),
    railWidth: typeof saved.railWidth === "number" && Number.isFinite(saved.railWidth) && saved.railWidth > 0 ? saved.railWidth : null,
    railPanels: stringList(saved.railPanels) ?? panels.filter((panel) => panel.open).map((panel) => panel.id),
    order: stringList(saved.order), stacks: parseStacks(saved.stacks), heights: positiveNumbers(saved.heights),
  };
}
function readLocalLayout(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
}

/** Shared scene, resizable right rail, and independently sized panels that can share a column. */
export function SpectateWorkspace({ children, panels, panelHeaderTarget, storageKey }: {
  children: ReactNode;
  panels: readonly SpectateWorkspacePanel[];
  panelHeaderTarget?: HTMLDivElement | null;
  storageKey: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const panelHeaders = useRef<HTMLDivElement>(null);
  const panelBody = useRef<HTMLElement>(null);
  const focusedPanelTab = useRef<string | null>(null);
  const drag = useRef<ResizeDrag | null>(null);
  const stackDrag = useRef<StackResize | null>(null);
  const tabDrag = useRef<{ id: string; pointer: number; x: number; y: number; moved: boolean } | null>(null);
  const suppressTabClick = useRef(false);
  const [tabDrop, setTabDrop] = useState<TabDrop | null>(null);
  // Desktop layout lives in host settings, mirrored in a browser cache so first paint already has it.
  // Mobile view keeps only a browser-local tab order and never touches either.
  const { layout: savedLayout, loaded: savedLoaded, save: saveLayout } = usePanelLayout(storageKey);
  const desktopCacheKey = `${storageKey}-desktop`;
  const [desktopLayout, setDesktopLayout] = useState<PanelLayout>(() => parseLayout(readLocalLayout(desktopCacheKey), panels) ?? EMPTY_LAYOUT);
  const [mobileLayout, setMobileLayout] = useState<PanelLayout>(EMPTY_LAYOUT);
  const desktopRef = useRef(desktopLayout);
  const loadedKey = useRef<string | null>(null);
  const initialViewport = useRef(typeof window === "undefined" ? 1024 : window.innerWidth);
  const [viewport, setViewport] = useState(initialViewport.current);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const panelsRef = useRef(panels);
  const previousOpenPanels = useRef<Set<string> | null>(null);
  const previousColumnCount = useRef(0);
  panelsRef.current = panels;
  const narrow = viewport <= 800;
  const layout = narrow ? mobileLayout : desktopLayout;
  const available = workspaceWidth || viewport;
  const panelTabs = panels.map((panel) => ({ ...panel, width: narrow ? available : clampWidth(layout.widths[panel.id] ?? panel.width ?? DEFAULT_WIDTH, available) }))
    .sort((a, b) => {
      const left = layout.order?.indexOf(a.id) ?? -1, right = layout.order?.indexOf(b.id) ?? -1;
      return (left < 0 ? Number.MAX_SAFE_INTEGER : left) - (right < 0 ? Number.MAX_SAFE_INTEGER : right);
    });
  type PanelTab = (typeof panelTabs)[number];
  const openTabs = panelTabs.filter((panel) => panel.open).slice(0, narrow ? 1 : panelTabs.length);
  const closedTabs = panelTabs.filter((panel) => !panel.open);
  // A column sits where its first open member falls in the tab order; stacked members follow stack order.
  const columns: { id: string; width: number; panels: PanelTab[] }[] = [];
  const placed = new Set<string>();
  for (const panel of openTabs) {
    if (placed.has(panel.id)) continue;
    const stack = narrow ? undefined : layout.stacks?.find((ids) => ids.includes(panel.id));
    const members = stack ? stack.map((id) => openTabs.find((tab) => tab.id === id)).filter((tab): tab is PanelTab => !!tab) : [panel];
    for (const member of members) placed.add(member.id);
    columns.push({ id: members[0]!.id, width: members[0]!.width, panels: members });
  }
  const contentWidth = columns.reduce((total, column) => total + column.width, 0);
  const railMaximum = Math.max(0, narrow ? available : available - Math.min(MIN_SCENE_WIDTH, available * 0.5));
  const railMinimum = Math.min(MIN_WIDTH, railMaximum);
  const railWidth = columns.length ? narrow ? available : Math.round(Math.min(railMaximum, Math.max(Math.min(railMinimum, available * 0.5), layout.railWidth ?? Math.min(contentWidth, Math.floor(available * 0.5))))) : 0;
  if (!narrow && columns.length === 1) columns[0]!.width = railWidth;
  const columnIds = columns.map((column) => column.id);
  const columnIdsRef = useRef(columnIds);
  columnIdsRef.current = columnIds;
  const weightOf = (id: string) => layout.heights?.[id] ?? 1;
  const commitDesktop = useCallback((next: PanelLayout) => {
    try { localStorage.setItem(desktopCacheKey, JSON.stringify(next)); } catch { /* Storage may be unavailable. */ }
    if (loadedKey.current === storageKey) saveLayout(next);
  }, [desktopCacheKey, storageKey, saveLayout]);
  const persistLayout = useCallback((next: PanelLayout, commit = true) => {
    if (narrow) {
      setMobileLayout(next);
      try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Storage may be unavailable. */ }
      return;
    }
    desktopRef.current = next;
    setDesktopLayout(next);
    if (commit) commitDesktop(next);
  }, [narrow, storageKey, commitDesktop]);

  useEffect(() => {
    setMobileLayout(parseLayout(readLocalLayout(storageKey), panelsRef.current) ?? EMPTY_LAYOUT);
  }, [storageKey]);
  useLayoutEffect(() => {
    if (!savedLoaded || narrow || loadedKey.current === storageKey) return;
    loadedKey.current = storageKey;
    const saved = parseLayout(savedLayout, panelsRef.current);
    // Without a saved layout, adopt this browser's cache or the layout stored before layouts lived in settings.
    const next = saved ?? parseLayout(readLocalLayout(desktopCacheKey), panelsRef.current) ?? parseLayout(readLocalLayout(storageKey), panelsRef.current) ?? EMPTY_LAYOUT;
    if (saved) {
      try { localStorage.setItem(desktopCacheKey, JSON.stringify(saved)); } catch { /* Storage may be unavailable. */ }
    } else if (next !== EMPTY_LAYOUT) commitDesktop(next);
    desktopRef.current = next;
    setDesktopLayout(next);
  }, [savedLoaded, savedLayout, narrow, storageKey, desktopCacheKey, commitDesktop]);
  useEffect(() => {
    let previousViewport = initialViewport.current;
    const update = () => {
      const next = window.innerWidth;
      setViewport(next);
      if (next <= 800 && previousViewport > 800) {
        for (const panel of panelsRef.current) if (panel.collapseOnNarrow) panel.toggle(false);
      }
      previousViewport = next;
      setWorkspaceWidth(root.current?.clientWidth || next);
    };
    const observer = new ResizeObserver(update);
    if (root.current) observer.observe(root.current);
    window.addEventListener("resize", update);
    update();
    return () => { observer.disconnect(); window.removeEventListener("resize", update); };
  }, []);
  useLayoutEffect(() => {
    const open = panels.filter((panel) => panel.open);
    const previous = previousOpenPanels.current;
    const selected = open.find((panel) => !previous?.has(panel.id)) ?? open[0];
    const ids = columnIdsRef.current;
    const restoresResizedPanels = layout.railPanels?.length === ids.length && ids.every((id) => layout.railPanels!.includes(id));
    // Only a panel that opens as a new column resets the rail; opening into a stack keeps its width.
    if (!narrow && previous && ids.length > 1 && ids.length > previousColumnCount.current && !restoresResizedPanels && open.some((panel) => !previous.has(panel.id))) {
      persistLayout({ ...layout, railWidth: null });
    }
    if (narrow && open.length > 1) {
      for (const panel of open) if (panel !== selected) panel.toggle(false);
    }
    previousOpenPanels.current = new Set((narrow && selected ? [selected] : open).map((panel) => panel.id));
    previousColumnCount.current = ids.length;
  }, [narrow, panels, layout, persistLayout]);
  useLayoutEffect(() => {
    const id = focusedPanelTab.current;
    if (!id) return;
    const selector = `[data-panel-toggle="${id}"]`;
    (panelHeaderTarget?.querySelector<HTMLButtonElement>(selector) ?? root.current?.querySelector<HTMLButtonElement>(selector))?.focus();
    focusedPanelTab.current = null;
  });

  const snapshot = (pointer: number, startX: number, left?: string): ResizeDrag => ({
    pointer, startX, railWidth, left,
    widths: Object.fromEntries(columns.map((column) => [column.id, column.width])),
  });
  const applyResize = (current: ResizeDrag, delta: number, commit = true) => {
    if (current.left) {
      const width = clampWidth(current.widths[current.left]! + delta, available);
      persistLayout({ ...layout, railWidth: current.railWidth, railPanels: Object.keys(current.widths), widths: { ...layout.widths, ...current.widths, [current.left]: width } }, commit);
    } else {
      const target = Math.max(railMinimum, Math.min(railMaximum, current.railWidth - delta));
      const widths = { ...layout.widths };
      const ids = Object.keys(current.widths);
      let remaining = target - Object.values(current.widths).reduce((total, width) => total + width, 0);
      if (ids.length > 1 && remaining > 0) {
        for (let index = 0; index < ids.length; index++) {
          const id = ids[index]!, extra = Math.floor(remaining / (ids.length - index));
          widths[id] = current.widths[id]! + extra;
          remaining -= extra;
        }
      }
      persistLayout({ ...layout, railWidth: target, railPanels: ids, widths }, commit);
    }
  };
  const beginResize = (event: PointerEvent<HTMLDivElement>, left?: string) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = snapshot(event.pointerId, event.clientX, left);
  };
  const move = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (Object.keys(current.widths).some((id) => !panelsRef.current.some((panel) => panel.id === id && panel.open))) {
      drag.current = null;
      return;
    }
    applyResize(current, event.clientX - current.startX, false);
  };
  // Pointer drags update the layout live and save once on release.
  const flushLayout = () => {
    if (!narrow) commitDesktop(desktopRef.current);
  };
  const endResize = (event: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    flushLayout();
  };
  const keyboardResize = (event: KeyboardEvent<HTMLDivElement>, left?: string) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    applyResize(snapshot(0, 0, left), event.key === "ArrowLeft" ? -20 : 20);
  };
  // The separator lives in the lower row; its previous sibling is the upper row.
  const stackSnapshot = (separator: HTMLElement, pointer: number, startY: number, upper: string, lower: string): StackResize | null => {
    const row = separator.parentElement, above = row?.previousElementSibling;
    if (!row || !above) return null;
    return {
      pointer, startY, upper, lower,
      upperHeight: above.getBoundingClientRect().height,
      lowerHeight: row.getBoundingClientRect().height,
      weight: weightOf(upper) + weightOf(lower),
    };
  };
  const applyStackResize = (current: StackResize, delta: number, commit = true) => {
    const total = current.upperHeight + current.lowerHeight;
    if (total <= 0) return;
    const minimum = Math.min(MIN_STACK_HEIGHT, total / 2);
    const upperHeight = Math.min(total - minimum, Math.max(minimum, current.upperHeight + delta));
    const upperWeight = current.weight * upperHeight / total;
    persistLayout({ ...layout, heights: { ...layout.heights, [current.upper]: upperWeight, [current.lower]: current.weight - upperWeight } }, commit);
  };
  const beginStackResize = (event: PointerEvent<HTMLDivElement>, upper: string, lower: string) => {
    const current = stackSnapshot(event.currentTarget, event.pointerId, event.clientY, upper, lower);
    if (!current) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    stackDrag.current = current;
  };
  const moveStack = (event: PointerEvent<HTMLDivElement>) => {
    const current = stackDrag.current;
    if (current?.pointer === event.pointerId) applyStackResize(current, event.clientY - current.startY, false);
  };
  const endStackResize = (event: PointerEvent<HTMLDivElement>) => {
    if (stackDrag.current?.pointer !== event.pointerId) return;
    stackDrag.current = null;
    flushLayout();
  };
  const keyboardStackResize = (event: KeyboardEvent<HTMLDivElement>, upper: string, lower: string) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    event.stopPropagation();
    const current = stackSnapshot(event.currentTarget, 0, 0, upper, lower);
    if (current) applyStackResize(current, event.key === "ArrowUp" ? -20 : 20);
  };
  const canReorder = (source: string, target: string | null): target is string => {
    const from = panelTabs.find((panel) => panel.id === source), to = panelTabs.find((panel) => panel.id === target);
    return !!from && !!to && from !== to && (narrow || from.open === to.open);
  };
  /** Moves a tab beside the target's column; an open stacked tab leaves its stack to become its own column. */
  const reorder = (source: string, target: string | null, placeAfter?: boolean) => {
    if (!canReorder(source, target)) return;
    const ids = panelTabs.map((panel) => panel.id);
    const display = narrow ? ids : [...closedTabs.map((panel) => panel.id), ...columns.flatMap((column) => column.panels.map((panel) => panel.id))];
    const after = placeAfter ?? display.indexOf(source) < display.indexOf(target);
    const unstack = !narrow && panelTabs.find((panel) => panel.id === source)!.open;
    const anchors = (unstack ? columns.find((column) => column.panels.some((panel) => panel.id === target))?.panels.map((panel) => panel.id).filter((id) => id !== source) : undefined) ?? [target];
    const order = ids.filter((id) => id !== source);
    const positions = anchors.map((id) => order.indexOf(id));
    order.splice(after ? Math.max(...positions) + 1 : Math.min(...positions), 0, source);
    focusedPanelTab.current = source;
    persistLayout({ ...layout, order, stacks: unstack ? withoutPanel(layout.stacks, source) : layout.stacks });
  };
  const canStack = (source: string, target: string | null, position?: StackPosition): target is string =>
    !narrow && !!position && source !== target && panelTabs.some((panel) => panel.id === source) && openTabs.some((panel) => panel.id === target);
  /** Snaps a tab above or below an open panel so both share its column; a closed tab opens there. */
  const stackPanel = (source: string, target: string | null, position?: StackPosition) => {
    if (!canStack(source, target, position)) return;
    const stacks = withoutPanel(layout.stacks, source);
    const index = stacks.findIndex((stack) => stack.includes(target));
    const stack = index < 0 ? [target] : [...stacks[index]!];
    stack.splice(stack.indexOf(target) + (position === "below" ? 1 : 0), 0, source);
    if (index < 0) stacks.push(stack);
    else stacks[index] = stack;
    const order = panelTabs.map((panel) => panel.id).filter((id) => id !== source);
    order.splice(order.indexOf(target) + 1, 0, source);
    focusedPanelTab.current = source;
    persistLayout({ ...layout, order, stacks });
    const panel = panels.find((item) => item.id === source);
    if (panel && !panel.open) panel.toggle(true);
  };
  const dropAt = (source: string, x: number, y: number): TabDrop => {
    const element = document.elementFromPoint(x, y);
    const header = element?.closest<HTMLElement>("[data-panel-header]:not([data-panel-inline])");
    if (header) {
      const id = header.dataset.panelHeader ?? null;
      return { source, target: canReorder(source, id) ? id : null };
    }
    const row = element?.closest<HTMLElement>("[data-panel-drop]");
    const id = row?.dataset.panelDrop ?? null;
    if (!row || !id) return { source, target: null };
    const box = row.getBoundingClientRect();
    const position: StackPosition = y < box.top + box.height / 2 ? "above" : "below";
    return canStack(source, id, position) ? { source, target: id, position } : { source, target: null };
  };
  const cancelTabDrag = () => { tabDrag.current = null; setTabDrop(null); };
  const moveTab = (event: PointerEvent<HTMLButtonElement>) => {
    const current = tabDrag.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 6) return;
    current.moved = true;
    const next = dropAt(current.id, event.clientX, event.clientY);
    setTabDrop((previous) => previous?.source === next.source && previous.target === next.target && previous.position === next.position ? previous : next);
  };
  const renderPanelTab = (panel: PanelTab, width?: number, inline = false) => (
    <div key={panel.id} data-panel-header={panel.id} data-panel-inline={inline ? "" : undefined}
      className={`flex min-w-0 shrink-0 items-center border-b-2 border-l border-l-app-border bg-app-bg ${narrow ? "h-11" : "h-10"} ${inline ? "border-t border-t-app-border" : ""} ${narrow && panel.open && panel.headerControls ? "col-span-3" : ""} ${panel.open || (tabDrop?.target === panel.id && !tabDrop.position) ? "border-b-app-accent" : "border-b-transparent"} ${tabDrop?.source === panel.id ? "opacity-60" : ""}`}
      style={{ width: narrow || inline ? undefined : panel.open ? width ?? panel.width : panel.closedWidth }}>
      <button data-panel-toggle={panel.id} type="button" aria-pressed={panel.open} aria-expanded={panel.open} aria-controls={panel.open ? panel.id : undefined}
        aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0) return;
          suppressTabClick.current = false;
          tabDrag.current = { id: panel.id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={moveTab}
        onPointerUp={(event) => {
          const current = tabDrag.current;
          if (!current || current.pointer !== event.pointerId) return;
          if (current.moved) {
            suppressTabClick.current = true;
            const drop = dropAt(current.id, event.clientX, event.clientY);
            if (drop.position) stackPanel(current.id, drop.target, drop.position);
            else reorder(current.id, drop.target);
          }
          cancelTabDrag();
        }}
        onPointerCancel={cancelTabDrag}
        onLostPointerCapture={(event) => { if (tabDrag.current?.pointer === event.pointerId) cancelTabDrag(); }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && tabDrag.current) {
            suppressTabClick.current = true;
            cancelTabDrag();
          }
          if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          event.preventDefault();
          // Open desktop tabs step between columns; a stacked tab first steps out beside its own column.
          const after = event.key === "ArrowRight";
          const column = !narrow && panel.open ? columns.find((item) => item.panels.some((member) => member.id === panel.id)) : undefined;
          const sequence = column ? columns.map((item) => item.id) : panelTabs.filter((item) => narrow || item.open === panel.open).map((item) => item.id);
          const next = column && column.panels.length > 1
            ? column.panels.find((member) => member.id !== panel.id)!.id
            : sequence[sequence.indexOf(panel.id) + (after ? 1 : -1)];
          if (next) reorder(panel.id, next, after);
        }}
        onClick={(event) => {
          if (suppressTabClick.current && event.detail !== 0) { suppressTabClick.current = false; return; }
          suppressTabClick.current = false;
          focusedPanelTab.current = panel.id;
          if (narrow) for (const other of panels) if (other.id !== panel.id && other.open) other.toggle(false);
          panel.toggle(!panel.open);
        }}
        className={`flex h-full min-w-0 flex-1 cursor-grab touch-none select-none items-center px-3 text-left text-app-label active:cursor-grabbing focus-visible:outline-2 focus-visible:outline-app-accent ${panel.open ? "text-app-accent" : "text-app-text-secondary hover:text-app-text"}`}>
        <span className="truncate">{panel.label}</span>
      </button>
      {panel.open && panel.headerControls}
    </div>
  );
  const headers = narrow ? <div data-mobile-panel-tabs="" className="grid w-full shrink-0 grid-cols-3 border-y border-app-border">{panelTabs.map((panel) => renderPanelTab(panel))}</div> : <>
    {closedTabs.length > 0 && <div className="flex max-w-full shrink-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">{closedTabs.map((panel) => renderPanelTab(panel))}</div>}
    <div ref={panelHeaders} data-spectate-panel-headers="" className="flex shrink-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" style={{ width: railWidth }}
      onScroll={(event) => { if (panelBody.current) panelBody.current.scrollLeft = event.currentTarget.scrollLeft; }}>
      {columns.map((column) => renderPanelTab(column.panels[0]!, column.width))}
    </div>
  </>;
  return <div ref={root} className="relative flex min-h-[32rem] w-full flex-1 flex-col overflow-hidden bg-app-bg @5xl/workspace:min-h-0"
    data-spectate-workspace="" data-spectate-view="" data-panel-width={railWidth} data-panel-collapsed={!panels.some((panel) => panel.collapseOnNarrow && panel.open)}>
    {!narrow && (panelHeaderTarget ? createPortal(headers, panelHeaderTarget) : <div className="flex shrink-0 flex-wrap items-end justify-end border-b border-app-border">{headers}</div>)}
    <div className={`relative flex min-h-0 flex-1 overflow-hidden ${narrow ? "flex-col" : ""}`}>
      <main className={`relative isolate flex min-h-0 min-w-0 flex-col overflow-hidden bg-app-bg ${narrow ? "h-[42rem] flex-none" : "flex-1"}`}>{children}</main>
      {narrow && headers}
      <div data-panel-rail="" className={`relative z-30 min-h-0 shrink-0 ${narrow && columns.length ? "h-96 border-t border-app-border" : ""}`} style={{ width: railWidth }}>
        {columns.length > 0 && !narrow && <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_panel()}
          aria-valuemin={railMinimum} aria-valuemax={railMaximum} aria-valuenow={railWidth}
          className="absolute inset-y-0 -left-1.5 z-50 w-3 cursor-col-resize touch-none outline-none focus-visible:bg-app-accent/30"
          onPointerDown={(event) => beginResize(event)} onPointerMove={move} onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize} onKeyDown={(event) => keyboardResize(event)} />}
        <aside ref={panelBody} onScroll={(event) => { if (panelHeaders.current) panelHeaders.current.scrollLeft = event.currentTarget.scrollLeft; }}
          className={`flex h-full min-h-0 w-full overflow-y-hidden border-l border-app-border bg-app-bg ${narrow ? "overflow-x-hidden" : "overflow-x-auto"}`} aria-label={m.spectate_telemetry()}>
          {columns.map((column, index) => <div key={column.id} data-panel-column={column.id}
            className="relative flex h-full shrink-0 flex-col" style={{ width: narrow ? "100%" : column.width }}>
            {index > 0 && !narrow && <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_between({ left: columns[index - 1]!.panels[0]!.label, right: column.panels[0]!.label })}
              aria-valuemin={clampWidth(0, available)}
              aria-valuemax={clampWidth(available, available)}
              aria-valuenow={columns[index - 1]!.width}
              className="absolute inset-y-0 left-0 z-40 w-3 cursor-col-resize touch-none outline-none focus-visible:bg-app-accent/30"
              onPointerDown={(event) => beginResize(event, columns[index - 1]!.id)} onPointerMove={move} onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize}
              onKeyDown={(event) => keyboardResize(event, columns[index - 1]!.id)} />}
            {column.panels.map((panel, row) => {
              const upper = column.panels[row - 1];
              const drop = tabDrop?.target === panel.id ? tabDrop.position : undefined;
              return <div key={panel.id} data-panel-drop={panel.id} className="relative flex min-h-0 flex-col"
                style={{ flex: column.panels.length > 1 ? `${weightOf(panel.id)} 1 0px` : "1 1 0px" }}>
                {upper && <>
                  <div role="separator" tabIndex={0} aria-orientation="horizontal" aria-label={m.spectate_resize_between({ left: upper.label, right: panel.label })}
                    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(100 * weightOf(upper.id) / (weightOf(upper.id) + weightOf(panel.id)))}
                    className="absolute inset-x-0 -top-1.5 z-40 h-3 cursor-row-resize touch-none outline-none focus-visible:bg-app-accent/30"
                    onPointerDown={(event) => beginStackResize(event, upper.id, panel.id)} onPointerMove={moveStack} onPointerUp={endStackResize} onPointerCancel={endStackResize} onLostPointerCapture={endStackResize}
                    onKeyDown={(event) => keyboardStackResize(event, upper.id, panel.id)} />
                  {renderPanelTab(panel, undefined, true)}
                </>}
                <section id={panel.id} aria-label={panel.label}
                  className="relative flex min-h-0 flex-1 flex-col overflow-hidden border-l border-app-border bg-app-bg">
                  {panel.content}
                </section>
                {drop && <div aria-hidden="true" data-panel-drop-indicator={drop}
                  className={`pointer-events-none absolute inset-x-0 z-50 h-1/2 bg-app-accent/15 ${drop === "above" ? "top-0 border-t-2" : "bottom-0 border-b-2"} border-app-accent`} />}
              </div>;
            })}
          </div>)}
          {/* Pinned to the visible right edge while columns overflow, so the last column stays resizable. */}
          {columns.length > 1 && !narrow && <div className="sticky right-0 z-40 w-0 shrink-0 self-stretch">
            <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_column({ panel: columns.at(-1)!.panels[0]!.label })}
              aria-valuemin={clampWidth(0, available)}
              aria-valuemax={clampWidth(available, available)}
              aria-valuenow={columns.at(-1)!.width}
              data-panel-end-resize=""
              className="absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none outline-none before:absolute before:inset-y-0 before:right-0 before:w-px before:bg-app-border hover:before:w-0.5 hover:before:bg-app-accent focus-visible:bg-app-accent/30"
              onPointerDown={(event) => beginResize(event, columns.at(-1)!.id)} onPointerMove={move} onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize}
              onKeyDown={(event) => keyboardResize(event, columns.at(-1)!.id)} />
          </div>}
        </aside>
      </div>
    </div>
  </div>;
}
