import { useEffect, useRef, useState, type PointerEvent, type RefObject } from "react";
import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
import { activePageIndex, deletePage, dockPages, movePage, renamePage, setActivePage, visiblePageIndexes } from "./panel-dock";
import type { WorkspacePagePreset } from "./workspace-layout";
import { pageLabel, type WorkspacePages } from "./workspace-pages";
import type { WorkspaceLayoutStore } from "./useWorkspaceLayout";

interface PagesInput {
  pages: WorkspacePages;
  pagePresets: readonly WorkspacePagePreset[];
  store: WorkspaceLayoutStore;
}

export function usePageRename({ pages, pagePresets, store: { desktopRef, applyDesktop } }: PagesInput) {
  const [renaming, setRenaming] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const renamingRef = useRef<number | null>(null);
  const openedAt = useRef(0);
  const close = () => { renamingRef.current = null; setRenaming(null); };
  const start = (index: number) => {
    const tab = pages.tabs.find((item) => item.index === index);
    if (!tab || tab.locked) return;
    renamingRef.current = index;
    openedAt.current = performance.now();
    setDraft(tab.label);
    setRenaming(index);
  };
  const commit = () => {
    const index = renamingRef.current;
    if (index === null) return;
    close();
    const name = draft.trim();
    if (name && name !== pageLabel(pages.tabs, index)) applyDesktop(renamePage(desktopRef.current, pagePresets, index, name));
  };
  return { renaming, renamingRef, openedAt, draft, setDraft, start, commit, close };
}
export type PageRename = ReturnType<typeof usePageRename>;

/** Returns the driver's page switch; it does nothing while a page is being edited. */
export function pageNavigator({ narrow, pagePresets, store: { desktopRef, editSnapshot, applyDesktop }, dockHidden, setDockHidden, closeRename, phoneDock, onPageSelected }: Omit<PagesInput, "pages"> & {
  narrow: boolean;
  dockHidden: boolean;
  setDockHidden: (hidden: boolean) => void;
  closeRename: () => void;
  phoneDock: RefObject<HTMLDivElement | null>;
  onPageSelected?: (presetId: string | undefined) => void;
}) {
  return (index: number) => {
    if (editSnapshot.current) return;
    if (dockHidden) setDockHidden(false);
    if (!visiblePageIndexes(desktopRef.current, pagePresets).includes(index) || index === activePageIndex(desktopRef.current, pagePresets)) return;
    closeRename();
    const next = setActivePage(desktopRef.current, pagePresets, index);
    applyDesktop(next);
    if (narrow) phoneDock.current?.scrollIntoView({ block: "start" });
    onPageSelected?.(pagePresets.find((preset) => preset.id === dockPages(next, pagePresets)[index]?.preset)?.id);
  };
}

function pageTabAt(strip: HTMLElement | null, x: number) {
  const tabs = [...(strip?.querySelectorAll<HTMLElement>("[data-dock-page]") ?? [])];
  const hit = tabs.find((tab) => { const box = tab.getBoundingClientRect(); return x >= box.left && x <= box.right; });
  if (hit) return hit;
  return tabs.length && x < tabs[0]!.getBoundingClientRect().left ? tabs[0] : tabs.at(-1);
}

export function usePageDrag({ strip, pagePresets, store: { desktopRef, applyDesktop }, enabled }: Omit<PagesInput, "pages"> & { strip: RefObject<HTMLDivElement | null>; enabled: boolean }) {
  const drag = useRef<{ index: number; pointer: number; x: number; moved: boolean; to: number } | null>(null);
  const [drop, setDrop] = useState<{ from: number; to: number } | null>(null);
  const suppressClick = useRef(false);
  const releaseClick = () => window.setTimeout(() => { suppressClick.current = false; }, 0);
  const cancel = () => {
    if (drag.current?.moved) {
      suppressClick.current = true;
      window.addEventListener("pointerup", releaseClick, { once: true });
    }
    drag.current = null;
    setDrop(null);
  };
  const move = (event: PointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (!current.moved && Math.abs(event.clientX - current.x) < 6) return;
    current.moved = true;
    const hit = pageTabAt(strip.current, event.clientX);
    const to = hit ? Number(hit.dataset.dockPage) : current.index;
    current.to = to;
    setDrop((previous) => previous?.from === current.index && previous.to === to ? previous : { from: current.index, to });
  };
  const end = (event: PointerEvent<HTMLElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    drag.current = null;
    setDrop(null);
    if (!current.moved) return;
    suppressClick.current = true;
    releaseClick();
    const next = movePage(desktopRef.current, pagePresets, current.index, current.to);
    if (next !== desktopRef.current) applyDesktop(next);
  };
  const handlers = (index: number) => enabled ? {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      suppressClick.current = false;
      if (!event.isPrimary || event.button !== 0) return;
      drag.current = { index, pointer: event.pointerId, x: event.clientX, moved: false, to: index };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: cancel,
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => { if (drag.current?.pointer === event.pointerId) cancel(); },
  } : {};
  return { drag, drop, suppressClick, handlers, cancel };
}
export type PageDrag = ReturnType<typeof usePageDrag>;

/** Keeps the active page in view and lists the pages the strip currently cuts off. */
export function useClippedPages({ pages: { tabs, activeIndex }, narrow, panelHeaderTarget, renaming }: {
  pages: WorkspacePages;
  narrow: boolean;
  panelHeaderTarget: HTMLDivElement | null | undefined;
  renaming: number | null;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [clippedPages, setClippedPages] = useState<number[]>([]);
  const pagesKey = tabs.map((tab) => `${tab.index}:${tab.label}`).join("|");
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
        const box = element.getBoundingClientRect();
        const offset = Math.min(0, tab.left - box.left) || Math.max(0, tab.right - box.right);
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
  return { strip, clippedPages };
}

export function usePageUndo({ pages, pagePresets, store: { desktopLayout, desktopRef, applyDesktop }, closeRename }: PagesInput & { closeRename: () => void }) {
  const [undo, setUndo] = useState<{ name: string; before: ReplayPanelLayout; after: ReplayPanelLayout } | null>(null);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (undo && desktopLayout !== undo.after) setUndo(null);
  }, [undo, desktopLayout]);
  useEffect(() => {
    if (!undo || paused) return;
    const timer = window.setTimeout(() => setUndo(null), 10000);
    return () => window.clearTimeout(timer);
  }, [undo, paused]);
  const deleteActive = () => {
    const before = desktopRef.current;
    const after = deletePage(before, pagePresets, pages.activeIndex);
    if (after === before) return;
    applyDesktop(after);
    closeRename();
    setPaused(false);
    setUndo({ name: pageLabel(pages.tabs, pages.activeIndex) ?? "", before, after });
  };
  const restore = () => {
    if (!undo) return;
    applyDesktop(undo.before);
    setUndo(null);
  };
  return { deletedName: undo?.name, setPaused, deleteActive, restore };
}
export type PageUndo = ReturnType<typeof usePageUndo>;
