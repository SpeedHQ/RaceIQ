import { Fragment, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ChevronDown, MoreHorizontal, PanelRightClose, PanelRightOpen, Sparkles, X } from "lucide-react";
import { Button, DropdownMenu, Tooltip, TooltipContent, TooltipTrigger, useMessages, usePanelLayout } from "./host";
import type { ReplayPanelLayout, ReplayPanelPage } from "@raceiq/shared/platform/runtime/display-settings";
import { SpectateDockCatalog } from "./SpectateDockCatalog";
import { useDockWidgets, type DockWidgetsInput } from "./dock-widgets/useDockWidgets";
import type { DockCategory } from "./dock-widgets/catalog";
import { CLASSIC_PRESET, MAX_DOCK_PAGES, activePageIndex, addPage, addToDock, adoptNewPresets, deletePage, dockPages, dockedPanelIds, duplicatePage, movePage, pageLayout, removeFromDock, removedPresets, renamePage, restorePresets, setActivePage, uniquePageName, visiblePageIndexes, withActivePage, type DockPagePreset } from "./panel-dock";
import { DockActionsContext, type DockAction } from "./dock-actions";

const DEFAULT_WIDTH = 310;
/** Height of a panel title bar (`h-9`), added to a panel's `minHeight` for its whole box. */
const TITLE_BAR_HEIGHT = 36;
const MIN_WIDTH = 270;
const MIN_SCENE_WIDTH = 320;
/** Width a page of dock widgets leaves the scene before its rail stops growing past half the workspace. */
const WIDGET_PAGE_SCENE_WIDTH = 480;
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
  /** Catalog group; base panels without one are listed under panels. */
  category?: DockCategory;
  width?: number;
  toggle: (open: boolean) => void;
  content: ReactNode;
  headerControls?: ReactNode;
  collapseOnNarrow?: boolean;
  defaultDocked?: boolean;
  /** Shown on every dock page, never offered by the catalog, and not removable. */
  pinned?: boolean;
  /** Share of its column's height against the panels stacked with it; 1 when absent. The user's own resize overrides it. */
  grow?: number;
  /** Least height the panel body needs, in px. A column shorter than its panels' minimums scrolls as one. */
  minHeight?: number;
  /** Describes the section under the cursor, so a page showing it carries the dock's section header. */
  scoped?: boolean;
}
type PanelLayout = ReplayPanelLayout;
const EMPTY_LAYOUT: PanelLayout = { widths: {}, railWidth: null, preset: CLASSIC_PRESET };
/** Two laps open on Time loss, the page after Overview, until the driver picks another. */
const COMPARE_LAYOUT: PanelLayout = { ...EMPTY_LAYOUT, activePage: 1 };
const NO_PAGE_PRESETS: readonly WorkspacePagePreset[] = [];
export interface WorkspacePagePreset extends DockPagePreset {
  label: string;
  /** The driving problem a premade page answers, and what on it shows the answer. */
  question?: string;
  lookFor?: string;
}

function DockBrief({ preset, border }: { preset: WorkspacePagePreset | undefined; border: string }) {
  if (!preset?.question) return null;
  return <div data-dock-brief={preset.id} className={`shrink-0 border-app-border bg-app-bg px-3.5 py-2 ${border}`}>
    <p className="text-app-label font-semibold text-app-text">{preset.question}</p>
    {preset.lookFor && <p className="text-app-caption leading-4 text-app-text-muted">{preset.lookFor}</p>}
  </div>;
}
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
  /** A drop beside the pinned panel lands after the last tab of its group, which sits before the pinned panel. */
  placeAfter?: boolean;
}
interface PinnedResize {
  pointer: number;
  startX: number;
  id: string;
  width: number;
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
function parsePage(saved: Partial<Record<keyof PanelLayout, unknown>>, panels: readonly SpectateWorkspacePanel[]): ReplayPanelPage {
  return {
    widths: positiveNumbers(saved.widths),
    railWidth: typeof saved.railWidth === "number" && Number.isFinite(saved.railWidth) && saved.railWidth > 0 ? saved.railWidth : null,
    railPanels: stringList(saved.railPanels) ?? panels.filter((panel) => panel.open && !panel.pinned).map((panel) => panel.id),
    order: stringList(saved.order), stacks: parseStacks(saved.stacks), heights: positiveNumbers(saved.heights), docked: stringList(saved.docked),
    preset: typeof saved.preset === "string" ? saved.preset : undefined, edited: saved.edited === true ? true : undefined,
    name: typeof saved.name === "string" && saved.name ? saved.name : undefined,
  };
}
/** Accepts the current layout shape and the legacy single telemetry width. */
function parseLayout(stored: unknown, panels: readonly SpectateWorkspacePanel[]): PanelLayout | null {
  if (typeof stored === "number" && Number.isFinite(stored) && stored > 0) {
    const telemetry = panels.find((panel) => panel.collapseOnNarrow);
    return { widths: telemetry ? { [telemetry.id]: stored } : {}, railWidth: null };
  }
  if (!stored || typeof stored !== "object") return null;
  const saved = stored as Partial<Record<keyof PanelLayout, unknown>>;
  const pages = Array.isArray(saved.pages)
    ? saved.pages.filter((page): page is Record<string, unknown> => !!page && typeof page === "object").slice(0, MAX_DOCK_PAGES - 1).map((page) => parsePage(page, panels))
    : undefined;
  return {
    ...parsePage(saved, panels), pages, knownPresets: stringList(saved.knownPresets),
    activePage: typeof saved.activePage === "number" && Number.isInteger(saved.activePage) && saved.activePage >= 0 ? saved.activePage : undefined,
  };
}
function readLocalLayout(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
}

/** Shared scene, resizable right rail, and independently sized panels that can share a column. */
export function SpectateWorkspace({ children, panels: basePanels, panelHeaderTarget, storageKey, dock, pagePresets: extraPresets = NO_PAGE_PRESETS, onPageSelected }: {
  children: ReactNode;
  panels: readonly SpectateWorkspacePanel[];
  panelHeaderTarget?: HTMLDivElement | null;
  storageKey: string;
  dock?: DockWidgetsInput;
  /** Premade pages built from the session's own panels, offered after the dock-widget pages. */
  pagePresets?: readonly WorkspacePagePreset[];
  /** The driver picked a page; restored layouts do not call it. */
  onPageSelected?: (presetId: string | undefined) => void;
}) {
  const m = useMessages();
  const dockWidgets = useDockWidgets(dock);
  const panels: readonly SpectateWorkspacePanel[] = dockWidgets.panels.length ? [...basePanels, ...dockWidgets.panels] : basePanels;
  const classicDocked = dockedPanelIds({ widths: {}, railWidth: null }, basePanels.filter((panel) => !panel.pinned)).join("\n");
  const pagePresets: readonly WorkspacePagePreset[] = useMemo(() => [
    { id: CLASSIC_PRESET, label: m.spectate_dock_page_classic(), docked: classicDocked ? classicDocked.split("\n") : [] },
    ...dockWidgets.presets,
    ...extraPresets,
  ], [m, classicDocked, dockWidgets.presets, extraPresets]);
  const root = useRef<HTMLDivElement>(null);
  const phoneDock = useRef<HTMLDivElement>(null);
  const drag = useRef<ResizeDrag | null>(null);
  const stackDrag = useRef<StackResize | null>(null);
  const pinnedDrag = useRef<PinnedResize | null>(null);
  const tabDrag = useRef<{ id: string; pointer: number; x: number; y: number; moved: boolean } | null>(null);
  const [tabDrop, setTabDrop] = useState<TabDrop | null>(null);
  const [editing, setEditing] = useState(false);
  const editSnapshot = useRef<{ restore: PanelLayout; baseline: PanelLayout } | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [renaming, setRenaming] = useState<number | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const renamingRef = useRef<number | null>(null);
  const renameOpenedAt = useRef(0);
  const pageDragRef = useRef<{ index: number; pointer: number; x: number; moved: boolean; to: number } | null>(null);
  const [pageDrop, setPageDrop] = useState<{ from: number; to: number } | null>(null);
  const suppressTabClick = useRef(false);
  const [status, setStatus] = useState("");
  const [clippedPages, setClippedPages] = useState<number[]>([]);
  const strip = useRef<HTMLDivElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const promptId = useId();
  const cardDrag = useRef<{ pointer: number; x: number; y: number; moved: boolean; stop: () => void } | null>(null);
  const publishActions = useContext(DockActionsContext);
  const dockApi = useRef<{ cardDropAt: (id: string, x: number, y: number) => { target: string | null; position?: StackPosition } | null; dockPanel: (id: string, target: string | null, position?: StackPosition) => void; finishEdit: () => void; cancelEdit: () => void; leaveEdit: () => void; cancelCardDrag: () => void; goToPage: (index: number) => void; escape: (event: globalThis.KeyboardEvent) => void }>(null!);
  // Desktop layout lives in host settings, mirrored in a browser cache so first paint already has it.
  const { layout: savedLayout, loaded: savedLoaded, save: saveLayout } = usePanelLayout(storageKey);
  const desktopCacheKey = `${storageKey}-desktop`;
  const defaultLayout = dock?.pair.b ? COMPARE_LAYOUT : EMPTY_LAYOUT;
  const [desktopLayout, setDesktopLayout] = useState<PanelLayout>(() => parseLayout(readLocalLayout(desktopCacheKey), panels) ?? defaultLayout);
  const desktopRef = useRef(desktopLayout);
  const loadedKey = useRef<string | null>(null);
  const initialViewport = useRef(typeof window === "undefined" ? 1024 : window.innerWidth);
  const [viewport, setViewport] = useState(initialViewport.current);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);
  const panelsRef = useRef(panels);
  panelsRef.current = panels;
  const narrow = viewport <= 800;
  const layout: ReplayPanelPage = pageLayout(desktopLayout, pagePresets);
  const available = workspaceWidth || viewport;
  const dockable = panels.filter((panel) => !panel.pinned);
  const dockHiddenKey = `${storageKey}-dock-hidden`;
  const [dockHidden, setDockHiddenState] = useState(() => readLocalLayout(dockHiddenKey) === true);
  const setDockHidden = (hidden: boolean) => {
    setDockHiddenState(hidden);
    try { localStorage.setItem(dockHiddenKey, JSON.stringify(hidden)); } catch { /* Storage may be unavailable. */ }
  };
  // Hiding the dock closes its panels so the scene takes the full width; editing always shows it.
  const dockShown = narrow || editing || !dockHidden;
  const dockedIds = new Set(dockShown ? dockedPanelIds(layout, dockable) : []);
  const pinnedColumns = narrow ? [] : panels.filter((panel) => panel.pinned && panel.open)
    .map((panel) => ({ ...panel, width: clampWidth(desktopLayout.widths[panel.id] ?? panel.width ?? DEFAULT_WIDTH, available) }));
  // Pinned panels narrow the scene and rail together, like a narrower page, instead of taking width from the scene alone.
  const pinnedScale = available > 0 ? Math.max(0, available - pinnedColumns.reduce((total, panel) => total + panel.width, 0)) / available : 1;
  const panelTabs = panels.filter((panel) => dockedIds.has(panel.id)).map((panel) => ({ ...panel, width: narrow ? available : clampWidth(layout.widths[panel.id] ?? panel.width ?? DEFAULT_WIDTH, available) }))
    .sort((a, b) => {
      const left = layout.order?.indexOf(a.id) ?? -1, right = layout.order?.indexOf(b.id) ?? -1;
      return (left < 0 ? Number.MAX_SAFE_INTEGER : left) - (right < 0 ? Number.MAX_SAFE_INTEGER : right);
    });
  type PanelTab = (typeof panelTabs)[number];
  const movableTabs = panelTabs;
  // A column sits where its first member falls in page order; stacked members follow stack order.
  const columns: { id: string; width: number; panels: PanelTab[] }[] = [];
  const placed = new Set<string>();
  if (!narrow) for (const panel of panelTabs) {
    if (placed.has(panel.id)) continue;
    const stack = layout.stacks?.find((ids) => ids.includes(panel.id));
    const members = stack ? stack.map((id) => panelTabs.find((tab) => tab.id === id)).filter((tab): tab is PanelTab => !!tab) : [panel];
    for (const member of members) placed.add(member.id);
    columns.push({ id: members[0]!.id, width: members[0]!.width, panels: members });
  }
  const contentWidth = columns.reduce((total, column) => total + column.width, 0);
  const railMaximum = Math.max(0, narrow ? available : available - Math.min(MIN_SCENE_WIDTH, available * 0.5));
  const railMinimum = Math.min(MIN_WIDTH, railMaximum);
  // A page made only of dock widgets is a dashboard: its rail takes the width its columns ask for while the scene keeps a usable share.
  const widgetPage = columns.length > 0 && columns.every((column) => column.panels.every((panel) => panel.minHeight));
  const defaultRail = Math.min(contentWidth, Math.floor(widgetPage ? Math.max(available * 0.5, available - WIDGET_PAGE_SCENE_WIDTH) : available * 0.5));
  const railWidth = narrow ? panelTabs.length ? available : 0 : columns.length ? Math.round(Math.min(railMaximum, Math.max(Math.min(railMinimum, available * 0.5), layout.railWidth ?? defaultRail))) : 0;
  if (!narrow && columns.length === 1) columns[0]!.width = railWidth;
  // Widget columns the user never sized share the rail before it scrolls sideways.
  if (!narrow && widgetPage && columns.length > 1 && contentWidth > railWidth && columns.every((column) => layout.widths[column.id] === undefined)) {
    const fitted = Math.max(MIN_WIDTH, Math.floor(railWidth / columns.length));
    for (const column of columns) column.width = Math.min(column.width, fitted);
  }
  const shownRailWidth = Math.round(railWidth * pinnedScale);
  const columnIds = columns.map((column) => column.id);
  const columnIdsRef = useRef(columnIds);
  columnIdsRef.current = columnIds;
  const weightOf = (id: string) => layout.heights?.[id] ?? panels.find((panel) => panel.id === id)?.grow ?? 1;
  const commitDesktop = useCallback((next: PanelLayout) => {
    try { localStorage.setItem(desktopCacheKey, JSON.stringify(next)); } catch { /* Storage may be unavailable. */ }
    if (loadedKey.current === storageKey) saveLayout(next);
  }, [desktopCacheKey, storageKey, saveLayout]);
  const applyDesktop = useCallback((next: PanelLayout, commit = true) => {
    desktopRef.current = next;
    setDesktopLayout(next);
    if (commit && !editSnapshot.current) commitDesktop(next);
  }, [commitDesktop]);
  const persistLayout = useCallback((next: ReplayPanelPage, commit = true) => {
    applyDesktop(withActivePage(desktopRef.current, pagePresets, next), commit);
  }, [applyDesktop, pagePresets]);

  useLayoutEffect(() => {
    if (!savedLoaded || loadedKey.current === storageKey) return;
    loadedKey.current = storageKey;
    const saved = parseLayout(savedLayout, panelsRef.current);
    // Without a saved layout, adopt this browser's cache or the layout stored before layouts lived in settings.
    const next = saved ?? parseLayout(readLocalLayout(desktopCacheKey), panelsRef.current) ?? parseLayout(readLocalLayout(storageKey), panelsRef.current) ?? defaultLayout;
    if (saved) {
      try { localStorage.setItem(desktopCacheKey, JSON.stringify(saved)); } catch { /* Storage may be unavailable. */ }
    } else if (next !== defaultLayout) commitDesktop(next);
    desktopRef.current = next;
    setDesktopLayout(next);
  }, [savedLoaded, savedLayout, storageKey, desktopCacheKey, defaultLayout, commitDesktop]);
  useLayoutEffect(() => {
    if (loadedKey.current !== storageKey) return;
    const adopted = adoptNewPresets(desktopRef.current, pagePresets);
    if (adopted !== desktopRef.current) applyDesktop(adopted);
  }, [desktopLayout, pagePresets, storageKey, applyDesktop]);
  useEffect(() => {
    const update = () => {
      const next = window.innerWidth;
      setViewport(next);
      setWorkspaceWidth(root.current?.clientWidth || next);
    };
    const observer = new ResizeObserver(update);
    if (root.current) observer.observe(root.current);
    window.addEventListener("resize", update);
    update();
    return () => { observer.disconnect(); window.removeEventListener("resize", update); };
  }, []);
  // Docked means shown: a panel is open exactly when the active page docks it.
  useEffect(() => {
    for (const panel of panels) {
      const docked = dockedIds.has(panel.id);
      if (!panel.pinned && panel.open !== docked) panel.toggle(docked);
    }
  });

  const snapshot = (pointer: number, startX: number, left?: string): ResizeDrag => ({
    pointer, startX, railWidth, left,
    widths: Object.fromEntries(columns.map((column) => [column.id, column.width])),
  });
  const applyResize = (current: ResizeDrag, delta: number, commit = true) => {
    if (current.left) {
      const width = clampWidth(current.widths[current.left]! + delta / pinnedScale, available);
      persistLayout({ ...layout, railWidth: current.railWidth, railPanels: Object.keys(current.widths), widths: { ...layout.widths, ...current.widths, [current.left]: width } }, commit);
    } else {
      const target = Math.max(railMinimum, Math.min(railMaximum, current.railWidth - delta / pinnedScale));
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
    if (!editSnapshot.current) commitDesktop(desktopRef.current);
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
  // A pinned column's width is stored on page 1 so it stays the same on every page.
  const resizePinned = (id: string, width: number, commit = true) =>
    applyDesktop({ ...desktopRef.current, widths: { ...desktopRef.current.widths, [id]: clampWidth(width, available) } }, commit);
  const beginPinnedResize = (event: PointerEvent<HTMLDivElement>, id: string, width: number) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pinnedDrag.current = { pointer: event.pointerId, startX: event.clientX, id, width };
  };
  const movePinned = (event: PointerEvent<HTMLDivElement>) => {
    const current = pinnedDrag.current;
    if (current?.pointer === event.pointerId) resizePinned(current.id, current.width - (event.clientX - current.startX), false);
  };
  const endPinned = (event: PointerEvent<HTMLDivElement>) => {
    if (pinnedDrag.current?.pointer !== event.pointerId) return;
    pinnedDrag.current = null;
    flushLayout();
  };
  const keyboardPinned = (event: KeyboardEvent<HTMLDivElement>, id: string, width: number) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    resizePinned(id, width + (event.key === "ArrowLeft" ? 20 : -20));
  };
  const canReorder = (source: string, target: string | null): target is string =>
    !!target && source !== target && movableTabs.some((panel) => panel.id === source) && movableTabs.some((panel) => panel.id === target);
  /** Moves a panel beside the target's column; a stacked panel leaves its stack to become its own column. */
  const reorder = (source: string, target: string | null, placeAfter?: boolean) => {
    if (!canReorder(source, target)) return;
    const ids = movableTabs.map((panel) => panel.id);
    const display = columns.flatMap((column) => column.panels.map((panel) => panel.id));
    const after = placeAfter ?? display.indexOf(source) < display.indexOf(target);
    const anchors = columns.find((column) => column.panels.some((panel) => panel.id === target))?.panels.map((panel) => panel.id).filter((id) => id !== source) ?? [target];
    const order = ids.filter((id) => id !== source);
    const positions = anchors.map((id) => order.indexOf(id));
    order.splice(after ? Math.max(...positions) + 1 : Math.min(...positions), 0, source);
    persistLayout({ ...layout, order, stacks: withoutPanel(layout.stacks, source) });
  };
  const canStack = (source: string, target: string | null, position?: StackPosition): target is string =>
    !narrow && !!position && source !== target && movableTabs.some((panel) => panel.id === source) && movableTabs.some((panel) => panel.id === target);
  /** Snaps a panel above or below another so both share its column. */
  const stackPanel = (source: string, target: string | null, position?: StackPosition) => {
    if (!canStack(source, target, position)) return;
    const stacks = withoutPanel(layout.stacks, source);
    const index = stacks.findIndex((stack) => stack.includes(target));
    const stack = index < 0 ? [target] : [...stacks[index]!];
    stack.splice(stack.indexOf(target) + (position === "below" ? 1 : 0), 0, source);
    if (index < 0) stacks.push(stack);
    else stacks[index] = stack;
    const order = movableTabs.map((panel) => panel.id).filter((id) => id !== source);
    order.splice(order.indexOf(target) + 1, 0, source);
    persistLayout({ ...layout, order, stacks });
  };
  const dropAt = (source: string, x: number, y: number): TabDrop => {
    const element = document.elementFromPoint(x, y);
    if (element?.closest("[data-panel-pinned]")) {
      const edge = columns.at(-1)?.panels.at(-1)?.id ?? null;
      return { source, target: edge !== null && canReorder(source, edge) ? edge : null, placeAfter: true };
    }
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
  const pageLocked = !!layout.preset;
  const editActive = editing && !narrow && !pageLocked;
  const cardDropAt = (id: string, x: number, y: number): { target: string | null; position?: StackPosition } | null => {
    let inRail = false;
    for (const element of document.elementsFromPoint(x, y)) {
      if (element.closest("[data-dock-catalog]")) return null;
      const header = element.closest<HTMLElement>("[data-panel-header]:not([data-panel-inline])");
      if (header) {
        const target = header.dataset.panelHeader ?? null;
        return { target: columns.some((column) => column.id === target) ? target : null };
      }
      const row = element.closest<HTMLElement>("[data-panel-drop]");
      const rowId = row?.dataset.panelDrop;
      if (row && rowId && rowId !== id) {
        const box = row.getBoundingClientRect();
        return { target: rowId, position: y < box.top + box.height / 2 ? "above" : "below" };
      }
      if (element.closest("[data-panel-rail], [data-panel-pinned]")) inRail = true;
    }
    return inRail ? { target: null } : null;
  };
  const dockPanel = (id: string, target: string | null, position?: StackPosition) => {
    const base = addToDock(layout, dockable, id);
    const order = movableTabs.map((panel) => panel.id).filter((item) => item !== id);
    let stacks = base.stacks;
    if (target && position && order.includes(target)) {
      stacks = withoutPanel(base.stacks, id);
      const index = stacks.findIndex((stack) => stack.includes(target));
      const stack = index < 0 ? [target] : [...stacks[index]!];
      stack.splice(stack.indexOf(target) + (position === "below" ? 1 : 0), 0, id);
      if (index < 0) stacks.push(stack);
      else stacks[index] = stack;
      order.splice(order.indexOf(target) + 1, 0, id);
    } else if (target && order.includes(target)) {
      const anchors = columns.find((column) => column.id === target)?.panels.map((panel) => panel.id) ?? [target];
      order.splice(Math.max(...anchors.map((anchor) => order.indexOf(anchor))) + 1, 0, id);
    } else order.push(id);
    const newColumns = target && position ? columns.map((column) => column.id) : [...columns.map((column) => column.id), id];
    const restoresResizedPanels = layout.railPanels?.length === newColumns.length && newColumns.every((column) => layout.railPanels!.includes(column));
    persistLayout({ ...base, order, stacks, railWidth: newColumns.length > columns.length && newColumns.length > 1 && !restoresResizedPanels ? null : base.railWidth });
    setStatus(m.spectate_dock_added({ panel: panelLabel(id) }));
  };
  const undockPanel = (id: string) => {
    persistLayout(removeFromDock(layout, dockable, id));
    setStatus(m.spectate_dock_removed({ panel: panelLabel(id) }));
  };
  const cancelCardDrag = () => { cardDrag.current?.stop(); cardDrag.current = null; setTabDrop(null); };
  const beginCardDrag = (id: string, event: PointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    cancelCardDrag();
    const state = { pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false, stop: () => {} };
    const hover = (x: number, y: number) => {
      const drop = dockApi.current.cardDropAt(id, x, y);
      return drop ? { source: id, target: drop.target, position: drop.position } : null;
    };
    const onMove = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== state.pointer) return;
      if (!state.moved && Math.hypot(e.clientX - state.x, e.clientY - state.y) < 6) return;
      state.moved = true;
      const next = hover(e.clientX, e.clientY);
      setTabDrop((previous) => previous?.source === next?.source && previous?.target === next?.target && previous?.position === next?.position ? previous : next);
    };
    const onUp = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== state.pointer) return;
      const drop = state.moved ? dockApi.current.cardDropAt(id, e.clientX, e.clientY) : null;
      dockApi.current.cancelCardDrag();
      if (drop) dockApi.current.dockPanel(id, drop.target, drop.position);
    };
    const onCancel = (e: globalThis.PointerEvent) => { if (e.pointerId === state.pointer) dockApi.current.cancelCardDrag(); };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    state.stop = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
    cardDrag.current = state;
  };
  const closeRename = () => { renamingRef.current = null; setRenaming(null); };
  const finishEdit = () => {
    if (!editSnapshot.current) return;
    editSnapshot.current = null;
    closeRename();
    setDiscarding(false);
    setEditing(false);
    commitDesktop(desktopRef.current);
  };
  const leaveEdit = () => {
    const snapshot = editSnapshot.current;
    if (!snapshot) return;
    cancelCardDrag();
    editSnapshot.current = null;
    closeRename();
    setDiscarding(false);
    setEditing(false);
    desktopRef.current = snapshot.restore;
    setDesktopLayout(snapshot.restore);
  };
  const cancelEdit = () => {
    const snapshot = editSnapshot.current;
    if (!snapshot) return;
    cancelCardDrag();
    if (desktopRef.current === snapshot.baseline) leaveEdit();
    else setDiscarding(true);
  };
  const keepEditing = () => {
    setDiscarding(false);
    root.current?.querySelector<HTMLElement>("[data-dock-cancel]")?.focus();
  };
  const trapDiscardTab = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const buttons = event.currentTarget.querySelectorAll<HTMLElement>("button");
    const first = buttons[0], last = buttons[buttons.length - 1];
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  const newPageName = () => uniquePageName(pageTabs.map((tab) => tab.label), (n) => m.spectate_dock_page({ number: n }), pageTabs.length + 1);
  const copyName = (index: number) => {
    const source = pageTabs.find((tab) => tab.index === index)?.label ?? "";
    return uniquePageName(pageTabs.map((tab) => tab.label), (n) => {
      const make = (name: string) => n === 1 ? m.spectate_dock_page_copy({ name }) : m.spectate_dock_page_copy_numbered({ name, number: n });
      return make(source.slice(0, Math.max(0, 40 - make("").length)).trimEnd());
    });
  };
  const startEdit = (restore: PanelLayout, baseline: PanelLayout) => {
    editSnapshot.current = { restore, baseline };
    closeRename();
    setDiscarding(false);
    applyDesktop(baseline);
    setDockHidden(false);
    setEditing(true);
  };
  const beginEdit = () => {
    if (narrow || editSnapshot.current) return;
    const before = desktopRef.current;
    const baseline = pageLocked ? duplicatePage(before, pagePresets, activeIndex, copyName(activeIndex)) : before;
    if (pageLocked && baseline === before) return;
    startEdit(before, baseline);
  };
  const beginNewPage = () => {
    if (narrow || editSnapshot.current) return;
    const before = desktopRef.current;
    const baseline = addPage(before, pagePresets, newPageName());
    if (baseline !== before) startEdit(before, baseline);
  };
  const duplicateActive = () => {
    if (narrow) return;
    closeRename();
    applyDesktop(duplicatePage(desktopRef.current, pagePresets, activeIndex, copyName(activeIndex)));
  };
  const startRename = (index: number) => {
    const tab = pageTabs.find((item) => item.index === index);
    if (!tab || tab.locked) return;
    renamingRef.current = index;
    renameOpenedAt.current = performance.now();
    setRenameDraft(tab.label);
    setRenaming(index);
  };
  const commitRename = () => {
    const index = renamingRef.current;
    if (index === null) return;
    closeRename();
    const name = renameDraft.trim();
    if (name && name !== pageTabs.find((item) => item.index === index)?.label) applyDesktop(renamePage(desktopRef.current, pagePresets, index, name));
  };
  const cancelPageDrag = () => {
    if (pageDragRef.current?.moved) {
      suppressTabClick.current = true;
      window.addEventListener("pointerup", () => window.setTimeout(() => { suppressTabClick.current = false; }, 0), { once: true });
    }
    pageDragRef.current = null;
    setPageDrop(null);
  };
  const beginPageDrag = (event: PointerEvent<HTMLElement>, index: number) => {
    suppressTabClick.current = false;
    if (!event.isPrimary || event.button !== 0) return;
    pageDragRef.current = { index, pointer: event.pointerId, x: event.clientX, moved: false, to: index };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const movePageDrag = (event: PointerEvent<HTMLElement>) => {
    const current = pageDragRef.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (!current.moved && Math.abs(event.clientX - current.x) < 6) return;
    current.moved = true;
    const tabs = [...(strip.current?.querySelectorAll<HTMLElement>("[data-dock-page]") ?? [])];
    const hit = tabs.find((tab) => { const box = tab.getBoundingClientRect(); return event.clientX >= box.left && event.clientX <= box.right; })
      ?? (tabs.length && event.clientX < tabs[0]!.getBoundingClientRect().left ? tabs[0] : tabs.at(-1));
    const to = hit ? Number(hit.dataset.dockPage) : current.index;
    current.to = to;
    setPageDrop((previous) => previous?.from === current.index && previous.to === to ? previous : { from: current.index, to });
  };
  const endPageDrag = (event: PointerEvent<HTMLElement>) => {
    const current = pageDragRef.current;
    if (!current || current.pointer !== event.pointerId) return;
    pageDragRef.current = null;
    setPageDrop(null);
    if (!current.moved) return;
    suppressTabClick.current = true;
    window.setTimeout(() => { suppressTabClick.current = false; }, 0);
    const next = movePage(desktopRef.current, pagePresets, current.index, current.to);
    if (next !== desktopRef.current) applyDesktop(next);
  };
  const goToPage = (index: number) => {
    if (editSnapshot.current) return;
    if (dockHidden) setDockHidden(false);
    if (!visiblePageIndexes(desktopRef.current, pagePresets).includes(index) || index === activePageIndex(desktopRef.current, pagePresets)) return;
    closeRename();
    const next = setActivePage(desktopRef.current, pagePresets, index);
    applyDesktop(next);
    if (narrow) phoneDock.current?.scrollIntoView({ block: "start" });
    onPageSelected?.(pagePresets.find((preset) => preset.id === dockPages(next, pagePresets)[index]?.preset)?.id);
  };
  const escape = (event: globalThis.KeyboardEvent) => {
    if (event.key !== "Escape" || renamingRef.current !== null) return;
    if (pageDragRef.current) { event.preventDefault(); event.stopPropagation(); cancelPageDrag(); return; }
    if (!editSnapshot.current) return;
    if (cardDrag.current) { event.preventDefault(); cancelCardDrag(); return; }
    if (tabDrag.current) { event.preventDefault(); event.stopPropagation(); cancelTabDrag(); return; }
    if (discarding) { event.preventDefault(); event.stopPropagation(); keepEditing(); return; }
    cancelEdit();
  };
  dockApi.current = { cardDropAt, dockPanel, finishEdit, cancelEdit, leaveEdit, cancelCardDrag, goToPage, escape };
  useEffect(() => {
    if ((narrow || pageLocked) && editing) dockApi.current.leaveEdit();
  }, [narrow, pageLocked, editing]);
  useEffect(() => {
    if (discarding) keepButton.current?.focus();
  }, [discarding]);
  useEffect(() => {
    if (narrow) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      // Alt+1 … Alt+9 are pages 1–9; Alt+0 is page 10, as on a keyboard's number row.
      const digit = /^Digit([0-9])$/.exec(event.code)?.[1];
      if (!digit || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input:not([type=range]), textarea, select, [contenteditable]:not([contenteditable=false])")) return;
      event.preventDefault();
      const pageIndex = visiblePageIndexes(desktopRef.current, pagePresets)[digit === "0" ? 9 : Number(digit) - 1];
      if (pageIndex !== undefined) dockApi.current.goToPage(pageIndex);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [narrow, pagePresets]);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => dockApi.current.escape(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  useEffect(() => () => cardDrag.current?.stop(), []);
  const moveTab = (event: PointerEvent<HTMLElement>) => {
    const current = tabDrag.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) < 6) return;
    current.moved = true;
    const next = dropAt(current.id, event.clientX, event.clientY);
    setTabDrop((previous) => previous?.source === next.source && previous.target === next.target && previous.position === next.position && previous.placeAfter === next.placeAfter ? previous : next);
  };
  const renderTitleBar = (panel: SpectateWorkspacePanel, inline = false) => {
    const dockedPanel = !panel.pinned;
    const draggable = editActive && dockedPanel;
    return <div key={`${panel.id}-titlebar`} data-panel-titlebar={panel.id} data-panel-header={dockedPanel ? panel.id : undefined} data-panel-inline={dockedPanel && inline ? "" : undefined}
      className={`flex h-9 min-w-0 shrink-0 items-center gap-2 px-3.5 text-app-label ${inline ? "border-t border-t-app-border" : ""} ${draggable ? "cursor-grab touch-none select-none bg-app-surface active:cursor-grabbing" : "bg-app-bg"} ${tabDrop?.target === panel.id && !tabDrop.position ? "bg-app-accent/10" : ""} ${tabDrop?.source === panel.id ? "opacity-60" : ""}`}
      onPointerDown={draggable ? (event) => {
        if (!event.isPrimary || event.button !== 0 || (event.target as HTMLElement).closest("[data-dock-remove], [data-panel-titlebar-controls]")) return;
        tabDrag.current = { id: panel.id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
        event.currentTarget.setPointerCapture(event.pointerId);
      } : undefined}
      onPointerMove={draggable ? moveTab : undefined}
      onPointerUp={draggable ? (event) => {
        const current = tabDrag.current;
        if (!current || current.pointer !== event.pointerId) return;
        if (current.moved) {
          const drop = dropAt(current.id, event.clientX, event.clientY);
          if (drop.position) stackPanel(current.id, drop.target, drop.position);
          else reorder(current.id, drop.target, drop.placeAfter);
        }
        cancelTabDrag();
      } : undefined}
      onPointerCancel={draggable ? cancelTabDrag : undefined}
      onLostPointerCapture={draggable ? (event) => { if (tabDrag.current?.pointer === event.pointerId) cancelTabDrag(); } : undefined}>
      <span className="min-w-0 flex-1 truncate text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-app-text-secondary">{panel.label}</span>
      {panel.headerControls && <span data-panel-titlebar-controls="" className="flex shrink-0 items-center gap-1">{panel.headerControls}</span>}
      {draggable && <button data-dock-remove={panel.id} type="button" aria-label={m.spectate_dock_remove({ panel: panel.label })}
        onClick={() => undockPanel(panel.id)}
        className="flex h-8 w-8 shrink-0 items-center justify-center text-app-text-secondary hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent"><X size={14} aria-hidden="true" /></button>}
    </div>;
  };
  const activeIndex = activePageIndex(desktopLayout, pagePresets);
  const pages = dockPages(desktopLayout, pagePresets);
  const pageTabs = visiblePageIndexes(desktopLayout, pagePresets).map((index, position) => {
    const preset = pagePresets.find((item) => item.id === pages[index]!.preset);
    return { index, question: preset?.question, shortcut: narrow || position > 9 ? undefined : `Alt+${(position + 1) % 10}`, locked: !!preset, label: preset?.label ?? (pages[index]!.name?.trim() || m.spectate_dock_page({ number: position + 1 })) };
  });
  const pagesKey = pageTabs.map((tab) => `${tab.index}:${tab.label}`).join("|");
  useEffect(() => {
    const element = strip.current;
    if (!element) return;
    let frame = 0;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const measure = () => {
      frame = 0;
      const box = element.getBoundingClientRect();
      const clipped = [...element.querySelectorAll<HTMLElement>("[data-dock-page]")]
        .filter((tab) => { const tabBox = tab.getBoundingClientRect(); return tabBox.left < box.left - 0.5 || tabBox.right > box.right + 0.5; })
        .map((tab) => Number(tab.dataset.dockPage));
      setClippedPages((previous) => previous.length === clipped.length && previous.every((value, position) => value === clipped[position]) ? previous : clipped);
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    const reveal = () => {
      const tab = element.querySelector(`[data-dock-page="${activeIndex}"]`)?.getBoundingClientRect();
      if (tab) {
        const strip = element.getBoundingClientRect();
        const offset = Math.min(0, tab.left - strip.left) || Math.max(0, tab.right - strip.right);
        // scrollIntoView would also scroll the phone page back up from the dock.
        if (offset) element.scrollBy({ left: offset, behavior: reduced ? "auto" : "smooth" });
      }
      schedule();
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(element);
    element.addEventListener("scroll", schedule, { passive: true });
    reveal();
    return () => { observer.disconnect(); element.removeEventListener("scroll", schedule); cancelAnimationFrame(frame); };
  }, [pagesKey, activeIndex, narrow, panelHeaderTarget, renaming]);
  const activePreset = pagePresets.find((preset) => preset.id === pages[activeIndex]?.preset);
  const panelLabel = (id: string) => panels.find((panel) => panel.id === id)?.label ?? id;
  const [undo, setUndo] = useState<{ name: string; before: PanelLayout; after: PanelLayout } | null>(null);
  const [undoPaused, setUndoPaused] = useState(false);
  useEffect(() => {
    if (undo && desktopLayout !== undo.after) setUndo(null);
  }, [undo, desktopLayout]);
  useEffect(() => {
    if (!undo || undoPaused) return;
    const timer = window.setTimeout(() => setUndo(null), 10000);
    return () => window.clearTimeout(timer);
  }, [undo, undoPaused]);
  const deleteActivePage = () => {
    const before = desktopRef.current;
    const after = deletePage(before, pagePresets, activeIndex);
    if (after === before) return;
    const name = pageTabs.find(({ index }) => index === activeIndex)?.label ?? "";
    applyDesktop(after);
    closeRename();
    setUndoPaused(false);
    setUndo({ name, before, after });
  };
  const undoDelete = () => {
    if (!undo) return;
    applyDesktop(undo.before);
    setUndo(null);
  };
  const pagesFull = pages.length >= MAX_DOCK_PAGES;
  const pageLimit = m.spectate_dock_page_limit({ max: MAX_DOCK_PAGES });
  const narrowReason = m.spectate_dock_edit_narrow();
  const createReason = narrow ? narrowReason : pagesFull ? pageLimit : undefined;
  const editReason = narrow ? narrowReason : pageLocked && pagesFull ? pageLimit : undefined;
  const visibleIndexes = visiblePageIndexes(desktopLayout, pagePresets);
  const position = visibleIndexes.indexOf(activeIndex);
  const moveActive = (to: number | undefined) => { if (to !== undefined) applyDesktop(movePage(desktopRef.current, pagePresets, activeIndex, to)); };
  const dockActions: DockAction[] = editing ? [] : [
    { key: "dock-edit", label: m.spectate_dock_edit(), hint: editReason, disabled: !!editReason, onClick: beginEdit },
    { key: "dock-page-add", label: m.spectate_dock_page_add(), hint: createReason, disabled: !!createReason, onClick: beginNewPage },
    { key: "dock-page-rename", label: m.spectate_dock_page_rename(), hint: pageLocked ? m.spectate_dock_page_rename_builtin() : undefined, disabled: pageLocked, onClick: () => startRename(activeIndex) },
    { key: "dock-page-duplicate", label: m.spectate_dock_page_duplicate(), hint: createReason, disabled: !!createReason, onClick: duplicateActive },
    { key: "dock-page-separator-edit", type: "separator" },
    { key: "dock-page-move-left", label: m.spectate_dock_page_move_left(), disabled: position <= 0, onClick: () => moveActive(visibleIndexes[position - 1]) },
    { key: "dock-page-move-right", label: m.spectate_dock_page_move_right(), disabled: position < 0 || position >= visibleIndexes.length - 1, onClick: () => moveActive(visibleIndexes[position + 1]) },
    { key: "dock-page-separator", type: "separator" },
    ...(removedPresets(desktopLayout, pagePresets).length ? [{ key: "dock-page-restore", label: m.spectate_dock_page_restore_all(), onClick: () => applyDesktop(restorePresets(desktopRef.current, pagePresets)) }] : []),
    { key: "dock-page-delete", label: m.spectate_dock_page_delete(), disabled: pageTabs.length <= 1, onClick: deleteActivePage },
  ];
  const dockActionsRef = useRef(dockActions);
  dockActionsRef.current = dockActions;
  const dockActionsKey = dockActions.map((action) => action.type === "separator" ? action.key : `${action.key}:${action.label}:${action.disabled ? 1 : 0}:${action.hint ?? ""}`).join("|");
  useEffect(() => {
    publishActions?.(dockActionsRef.current.map((action) => action.type === "separator" ? action : {
      ...action,
      onClick: () => { const current = dockActionsRef.current.find((item) => item.key === action.key); if (current && current.type !== "separator") current.onClick(); },
    }));
  }, [publishActions, dockActionsKey]);
  useEffect(() => () => publishActions?.([]), [publishActions]);
  const renderTab = ({ index, question, shortcut, label, locked }: (typeof pageTabs)[number]) => {
    if (renaming === index) return <input key={index} data-dock-page-name="" type="text" aria-label={m.spectate_dock_page_name()} value={renameDraft} maxLength={40} autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setRenameDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); commitRename(); }
        else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); closeRename(); }
      }}
      onBlur={(event) => {
        // Closing the actions menu hands focus back to its trigger right after the field opens; that is not the user leaving.
        if (performance.now() - renameOpenedAt.current < 300) { event.currentTarget.focus(); return; }
        commitRename();
      }}
      className="w-40 min-w-0 shrink-0 rounded-md bg-app-surface-hover px-3 text-app-label font-medium text-app-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent" />;
    const dropSide = pageDrop && pageDrop.to === index && pageDrop.from !== index ? (pageDrop.to > pageDrop.from ? "right-0" : "left-0") : null;
    const props = {
      "data-dock-page": index,
      type: "button" as const,
      "aria-pressed": index === activeIndex,
      "aria-keyshortcuts": shortcut,
      onClick: () => {
        if (suppressTabClick.current) { suppressTabClick.current = false; return; }
        goToPage(index);
      },
      onDoubleClick: () => { if (!locked) startRename(index); },
      onPointerDown: (event: PointerEvent<HTMLElement>) => beginPageDrag(event, index),
      onPointerMove: movePageDrag,
      onPointerUp: endPageDrag,
      onPointerCancel: cancelPageDrag,
      onLostPointerCapture: (event: PointerEvent<HTMLElement>) => { if (pageDragRef.current?.pointer === event.pointerId) cancelPageDrag(); },
      className: `relative flex shrink-0 items-center rounded-md px-3 text-app-label focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent ${pageDrop?.from === index ? "opacity-60" : ""} ${index === activeIndex ? "bg-app-surface-hover font-medium text-app-text" : editing ? "cursor-not-allowed text-app-text-muted" : "text-app-text-secondary hover:text-app-text"}`,
    };
    const content = <>{label}{dropSide && <span aria-hidden="true" data-dock-page-drop="" className={`pointer-events-none absolute inset-y-0 w-0.5 bg-app-accent ${dropSide}`} />}</>;
    return question || shortcut
      ? <Tooltip key={index}><TooltipTrigger render={<button {...props} />}>{content}</TooltipTrigger><TooltipContent side="bottom">{question}{shortcut && <kbd className="font-sans tabular-nums text-app-text-muted">{shortcut}</kbd>}</TooltipContent></Tooltip>
      : <button key={index} {...props}>{content}</button>;
  };
  const hiddenTabs = pageTabs.filter((tab) => clippedPages.includes(tab.index));
  const headerRow = <div className="flex h-10 min-w-0 items-center justify-end gap-1 px-1">
    <div ref={strip} role="group" aria-label={m.spectate_dock_pages()} data-dock-pages="" className="flex h-8 min-w-0 gap-0.5 overflow-x-auto whitespace-nowrap rounded-lg bg-app-surface-alt p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {pageTabs.map(renderTab)}
    </div>
    {!editing && hiddenTabs.length > 0 && <DropdownMenu align="right"
      trigger={<button data-dock-pages-more="" type="button" aria-label={m.spectate_dock_pages_more()} className="flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-app-label text-app-text-secondary hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">
        <MoreHorizontal size={14} aria-hidden="true" />{hiddenTabs.length}
      </button>}
      items={hiddenTabs.map((tab) => ({ key: `page-${tab.index}`, label: tab.label, onClick: () => goToPage(tab.index) }))} />}
    {!editing && !publishActions && <DropdownMenu align="right"
      trigger={<button data-dock-actions="" type="button" className="flex h-8 shrink-0 items-center gap-1 rounded-md px-3 text-app-label text-app-text-secondary hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">
        {m.label_actions()}<ChevronDown size={14} aria-hidden="true" />
      </button>}
      items={dockActions} />}
    {!narrow && !editActive && <button data-dock-toggle="" type="button" aria-pressed={!dockHidden} aria-label={dockHidden ? m.spectate_dock_show() : m.spectate_dock_hide()} title={dockHidden ? m.spectate_dock_show() : m.spectate_dock_hide()}
      onClick={() => setDockHidden(!dockHidden)}
      className="flex size-8 shrink-0 items-center justify-center rounded-md text-app-text-secondary hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">
      {dockHidden ? <PanelRightOpen size={16} aria-hidden="true" /> : <PanelRightClose size={16} aria-hidden="true" />}
    </button>}
    {!editActive && panels.filter((panel) => panel.pinned).map((panel) => <Button key={panel.id} data-panel-toggle={panel.id} variant="app-outline" aria-pressed={panel.open} aria-expanded={panel.open} aria-controls={panel.open ? panel.id : undefined}
      onClick={() => panel.toggle(!panel.open)}
      className={`m-0.5 ml-1 flex h-8 shrink-0 items-center justify-center gap-1 border-app-accent px-3 text-app-label font-semibold ${panel.open ? "bg-app-accent text-app-on-filled hover:bg-app-accent" : "bg-transparent text-app-accent hover:bg-app-accent/10"}`}>
      <Sparkles size={14} aria-hidden="true" /><span className="truncate">{panel.label}</span>
    </Button>)}
  </div>;
  const headers = headerRow;
  const emptyPage = !editing && panelTabs.length === 0 && (narrow || !dockHidden);
  const emptyState = emptyPage && <div data-dock-empty="" className={`flex flex-col gap-2 border-app-border bg-app-bg p-4 ${narrow ? "border-t" : "shrink-0 border-l"}`} style={narrow ? undefined : { width: Math.round(clampWidth(DEFAULT_WIDTH, available) * pinnedScale) }}>
    <p className="text-app-label font-semibold text-app-text">{m.spectate_dock_page_empty_title()}</p>
    <p className="text-app-detail text-app-text-muted">{m.spectate_dock_page_empty_hint()}</p>
    {narrow
      ? <p className="text-app-detail text-app-text-secondary">{m.spectate_dock_edit_narrow()}</p>
      : <Button data-dock-empty-action="" variant="app-outline" onClick={beginEdit} className="self-start">{m.spectate_dock_page_empty_action()}</Button>}
  </div>;
  // One header names the section for every section widget on the page, instead of each widget repeating it.
  const scope = panelTabs.some((panel) => panel.scoped) ? dockWidgets.scope : null;
  const keySlot = scope ?? (panelTabs.length > 0 ? dockWidgets.lapKey : null);
  const panelSection = (panel: SpectateWorkspacePanel, sectionClass: string, inline = false) => <section id={panel.id} aria-label={panel.label} className={sectionClass}>
    {renderTitleBar(panel, inline)}
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">{panel.content}</div>
  </section>;
  return <div ref={root} className="relative flex min-h-[32rem] w-full flex-1 flex-col overflow-hidden bg-app-bg @5xl/workspace:min-h-0"
    data-spectate-workspace="" data-spectate-view="" data-panel-width={railWidth} data-panel-collapsed={!panels.some((panel) => panel.collapseOnNarrow && panel.open)}>
    {panelHeaderTarget && !narrow ? createPortal(headers, panelHeaderTarget) : <div className="flex shrink-0 justify-end border-b border-app-border">{headers}</div>}
    <div className={`relative flex min-h-0 flex-1 ${narrow ? "flex-col overflow-y-auto" : "overflow-hidden"}`}>
      <main className={`relative isolate flex min-h-0 min-w-0 flex-col overflow-hidden bg-app-bg ${narrow ? "h-[max(16rem,min(42rem,60svh))] flex-none max-sm:has-[[data-spectate-overview]]:h-auto" : "flex-1"}`}>
        {children}
        {editActive && <div data-dock-drawer="" className="absolute inset-y-0 right-0 z-[70] w-[min(22rem,100%)] border-l border-app-border bg-app-bg">
          <SpectateDockCatalog
            entries={panels.filter((panel) => !dockedIds.has(panel.id) && !panel.pinned).map((panel) => ({ id: panel.id, label: panel.label, category: panel.category ?? "panels", preview: panel.content }))}
            onAdd={(id) => dockPanel(id, null)}
            onCancel={cancelEdit} onDone={finishEdit} onCardPointerDown={beginCardDrag} />
          {discarding && <div className="absolute inset-0 z-10 flex items-center justify-center bg-app-bg/80 p-4">
            <div data-dock-discard="" role="alertdialog" aria-modal="true" aria-labelledby={`${promptId}-title`} aria-describedby={`${promptId}-body`} onKeyDown={trapDiscardTab}
              className="flex w-full flex-col gap-3 rounded-lg border border-app-border bg-app-surface p-4 shadow-lg">
              <h2 id={`${promptId}-title`} className="text-app-label font-semibold text-app-text">{m.spectate_dock_discard_title()}</h2>
              <p id={`${promptId}-body`} className="text-app-detail text-app-text-secondary">{m.spectate_dock_discard_body()}</p>
              <div className="flex justify-end gap-2">
                <button ref={keepButton} data-dock-discard-keep="" type="button" onClick={keepEditing}
                  className="flex h-8 items-center rounded-md bg-app-accent/10 px-3 text-app-label font-medium text-app-accent focus-visible:outline-2 focus-visible:outline-app-accent">{m.spectate_dock_discard_keep()}</button>
                <button data-dock-discard-confirm="" type="button" onClick={leaveEdit}
                  className="flex h-8 items-center rounded-md px-3 text-app-label text-app-text-secondary hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">{m.spectate_dock_discard_confirm()}</button>
              </div>
            </div>
          </div>}
        </div>}
      </main>
      {narrow ? <div ref={phoneDock} data-panel-rail="" data-dock-scoped={scope ? "" : undefined} className="flex min-h-svh shrink-0 flex-col" aria-label={m.spectate_telemetry()}>
        <DockBrief preset={activePreset} border="border-t" />
        {emptyState}
        {keySlot && <div className="sticky top-0 z-20 border-y border-app-border bg-app-bg">{keySlot}</div>}
        {[...panelTabs, ...panels.filter((panel) => panel.pinned && panel.open)].map((panel) => <div key={panel.id} className="flex flex-col border-t border-app-border" style={{ height: panel.minHeight ? panel.minHeight + TITLE_BAR_HEIGHT : undefined }}>
          {panelSection(panel, `relative flex flex-col overflow-hidden border-l border-app-border bg-app-bg ${panel.minHeight ? "min-h-0 flex-1" : "h-[min(28rem,80svh)]"}`)}
        </div>)}
      </div> : <>
      <div data-panel-rail="" data-dock-scoped={scope ? "" : undefined} className="relative z-30 flex min-h-0 shrink-0 flex-col" style={{ width: shownRailWidth }}>
        {columns.length > 0 && <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_panel()}
          aria-valuemin={railMinimum} aria-valuemax={railMaximum} aria-valuenow={railWidth}
          className="absolute inset-y-0 -left-1.5 z-50 w-3 cursor-col-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
          onPointerDown={(event) => beginResize(event)} onPointerMove={move} onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize} onKeyDown={(event) => keyboardResize(event)} />}
        <DockBrief preset={activePreset} border="border-b border-l" />
        {keySlot && <div className="shrink-0 border-b border-l border-app-border bg-app-bg">{keySlot}</div>}
        <aside className="flex min-h-0 min-w-0 flex-1 overflow-y-hidden overflow-x-auto border-l border-app-border bg-app-bg" aria-label={m.spectate_telemetry()}>
          {columns.map((column, index) => <Fragment key={column.id}>
            {/* Outside the column so it stays put while a column of fixed-size panels scrolls. */}
            {index > 0 && <div className="relative z-40 w-0 shrink-0 self-stretch">
              <div role="separator" data-column-resize={column.id} tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_between({ left: columns[index - 1]!.panels[0]!.label, right: column.panels[0]!.label })}
                aria-valuemin={clampWidth(0, available)}
                aria-valuemax={clampWidth(available, available)}
                aria-valuenow={columns[index - 1]!.width}
                className="absolute inset-y-0 left-0 w-3 cursor-col-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
                onPointerDown={(event) => beginResize(event, columns[index - 1]!.id)} onPointerMove={move} onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize}
                onKeyDown={(event) => keyboardResize(event, columns[index - 1]!.id)} />
            </div>}
            <div data-panel-column={column.id}
              className={`relative flex h-full shrink-0 flex-col overflow-y-auto ${index > 0 ? "shadow-[inset_1px_0_0_var(--app-border)]" : ""}`} style={{ width: Math.round(column.width * pinnedScale) }}>
            {column.panels.map((panel, row) => {
              const upper = column.panels[row - 1];
              const drop = tabDrop?.target === panel.id ? tabDrop.position : undefined;
              const stretch = column.panels.length > 1 ? `${weightOf(panel.id)} 1 0px` : "1 1 0px";
              // Panels share the column's height down to their minimums; below that the column scrolls as one.
              const minHeight = panel.minHeight ? panel.minHeight + TITLE_BAR_HEIGHT : column.panels.some((other) => other.minHeight) ? 256 : 0;
              return <div key={panel.id} data-panel-drop={panel.id} className="relative flex flex-col" style={{ flex: stretch, minHeight }}>
                {upper && <div role="separator" tabIndex={0} aria-orientation="horizontal" aria-label={m.spectate_resize_between({ left: upper.label, right: panel.label })}
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(100 * weightOf(upper.id) / (weightOf(upper.id) + weightOf(panel.id)))}
                  className="absolute inset-x-0 -top-1.5 z-40 h-3 cursor-row-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-x-0 after:top-1/2 after:h-0.5 after:-translate-y-1/2 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
                  onPointerDown={(event) => beginStackResize(event, upper.id, panel.id)} onPointerMove={moveStack} onPointerUp={endStackResize} onPointerCancel={endStackResize} onLostPointerCapture={endStackResize}
                  onKeyDown={(event) => keyboardStackResize(event, upper.id, panel.id)} />}
                {panelSection(panel, "relative flex min-h-0 flex-1 flex-col overflow-hidden border-l border-app-border bg-app-bg", row > 0)}
                {drop && <div aria-hidden="true" data-panel-drop-indicator={drop}
                  className={`pointer-events-none absolute inset-x-0 z-50 h-1/2 bg-app-accent/15 ${drop === "above" ? "top-0 border-t-2" : "bottom-0 border-b-2"} border-app-accent`} />}
              </div>;
            })}
            </div>
          </Fragment>)}
          {/* Pinned to the visible right edge while columns overflow, so the last column stays resizable. */}
          {columns.length > 1 && <div className="sticky right-0 z-40 w-0 shrink-0 self-stretch">
            <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_column({ panel: columns.at(-1)!.panels[0]!.label })}
              aria-valuemin={clampWidth(0, available)}
              aria-valuemax={clampWidth(available, available)}
              aria-valuenow={columns.at(-1)!.width}
              data-panel-end-resize=""
              className="absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none outline-none before:absolute before:inset-y-0 before:right-0 before:w-px before:bg-app-border hover:before:w-0.5 hover:before:bg-app-accent after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-0.5 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
              onPointerDown={(event) => beginResize(event, columns.at(-1)!.id)} onPointerMove={move} onPointerUp={endResize} onPointerCancel={endResize} onLostPointerCapture={endResize}
              onKeyDown={(event) => keyboardResize(event, columns.at(-1)!.id)} />
          </div>}
        </aside>
      </div>
        {emptyState}
        {pinnedColumns.map((panel) => <aside key={panel.id} data-panel-pinned={panel.id} aria-label={panel.label} className="relative z-30 flex h-full min-h-0 shrink-0 flex-col bg-app-bg" style={{ width: panel.width }}>
          <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_column({ panel: panel.label })}
            aria-valuemin={clampWidth(0, available)} aria-valuemax={clampWidth(available, available)} aria-valuenow={panel.width}
            className="absolute inset-y-0 left-0 z-40 w-3 cursor-col-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
            onPointerDown={(event) => beginPinnedResize(event, panel.id, panel.width)} onPointerMove={movePinned} onPointerUp={endPinned} onPointerCancel={endPinned} onLostPointerCapture={endPinned}
            onKeyDown={(event) => keyboardPinned(event, panel.id, panel.width)} />
          {panelSection(panel, "relative flex min-h-0 flex-1 flex-col overflow-hidden border-l border-app-border bg-app-bg")}
        </aside>)}
      </>}
    </div>
    {undo && <div role="status" data-dock-page-undo="" className="absolute bottom-3 right-3 z-[80] flex max-w-[min(24rem,calc(100%-1.5rem))] items-center gap-2 rounded-lg border border-app-border bg-app-surface px-3 py-2 text-app-label text-app-text-secondary shadow-lg"
      onMouseEnter={() => setUndoPaused(true)} onMouseLeave={() => setUndoPaused(false)}
      onFocus={() => setUndoPaused(true)} onBlur={() => setUndoPaused(false)}>
      <span className="min-w-0 flex-1">{m.spectate_dock_page_deleted({ name: undo.name })}</span>
      <button data-dock-page-undo-action="" type="button" onClick={undoDelete}
        className="flex h-7 shrink-0 items-center rounded-md px-2 font-medium text-app-accent hover:bg-app-accent/10 focus-visible:outline-2 focus-visible:outline-app-accent">{m.spectate_dock_undo()}</button>
    </div>}
    <div data-dock-status="" role="status" aria-live="polite" className="sr-only">{status}</div>
  </div>;
}
