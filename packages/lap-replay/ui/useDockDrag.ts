import { useEffect, useRef, useState, type PointerEvent } from "react";
import type { ReplayPanelPage } from "@raceiq/shared/platform/runtime/display-settings";
import type { WorkspaceGeometry } from "./workspace-geometry";
import { cardDropAt, reorderedPage, stackedPage, tabDropAt, type PanelDrop, type TabDrop } from "./workspace-moves";

const DRAG_THRESHOLD = 6;
const DROP_FIELDS = ["source", "target", "position", "placeAfter"] as const;
/** Keeps the previous object when nothing changed, so a drag inside one drop zone does not re-render. */
function settledDrop(previous: TabDrop | null, next: TabDrop | null) {
  return previous && next && DROP_FIELDS.every((field) => previous[field] === next[field]) ? previous : next;
}

/** Drags panels by title bar, and catalog cards into the dock; both preview their landing spot through `tabDrop`. */
export function useDockDrag({ layout, geometry, persistLayout, dockPanel }: {
  layout: ReplayPanelPage;
  geometry: WorkspaceGeometry;
  persistLayout: (next: ReplayPanelPage) => void;
  dockPanel: (id: string, drop: PanelDrop) => void;
}) {
  const [tabDrop, setTabDrop] = useState<TabDrop | null>(null);
  const tabDrag = useRef<{ id: string; pointer: number; x: number; y: number; moved: boolean } | null>(null);
  const cardDrag = useRef<{ stop: () => void } | null>(null);
  const latest = useRef({ columns: geometry.columns, dockPanel });
  latest.current = { columns: geometry.columns, dockPanel };

  const cancelTabDrag = () => { tabDrag.current = null; setTabDrop(null); };
  const dropTab = (id: string, drop: TabDrop) => {
    const next = drop.position ? stackedPage(layout, geometry, id, drop) : reorderedPage(layout, geometry, id, drop);
    if (next) persistLayout(next);
  };
  const titleBarHandlers = (id: string) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (!event.isPrimary || event.button !== 0 || (event.target as HTMLElement).closest("[data-dock-remove], [data-panel-titlebar-controls]")) return;
      tabDrag.current = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const current = tabDrag.current;
      if (!current || current.pointer !== event.pointerId) return;
      if (!current.moved && Math.hypot(event.clientX - current.x, event.clientY - current.y) < DRAG_THRESHOLD) return;
      current.moved = true;
      const next = tabDropAt(geometry, current.id, event.clientX, event.clientY);
      setTabDrop((previous) => settledDrop(previous, next));
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const current = tabDrag.current;
      if (!current || current.pointer !== event.pointerId) return;
      if (current.moved) dropTab(current.id, tabDropAt(geometry, current.id, event.clientX, event.clientY));
      cancelTabDrag();
    },
    onPointerCancel: cancelTabDrag,
    onLostPointerCapture: (event: PointerEvent<HTMLElement>) => { if (tabDrag.current?.pointer === event.pointerId) cancelTabDrag(); },
  });

  const cancelCardDrag = () => { cardDrag.current?.stop(); cardDrag.current = null; setTabDrop(null); };
  const beginCardDrag = (id: string, event: PointerEvent<HTMLElement>) => {
    if (!event.isPrimary || event.button !== 0) return;
    cancelCardDrag();
    const { pointerId: pointer, clientX: startX, clientY: startY } = event;
    let moved = false;
    const onMove = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointer) return;
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < DRAG_THRESHOLD) return;
      moved = true;
      const drop = cardDropAt(latest.current.columns, id, e.clientX, e.clientY);
      setTabDrop((previous) => settledDrop(previous, drop && { source: id, ...drop }));
    };
    const onUp = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== pointer) return;
      const drop = moved ? cardDropAt(latest.current.columns, id, e.clientX, e.clientY) : null;
      cancelCardDrag();
      if (drop) latest.current.dockPanel(id, drop);
    };
    const onCancel = (e: globalThis.PointerEvent) => { if (e.pointerId === pointer) cancelCardDrag(); };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    cardDrag.current = {
      stop: () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
      },
    };
  };
  useEffect(() => () => cardDrag.current?.stop(), []);

  return { tabDrop, tabDrag, cardDrag, titleBarHandlers, cancelTabDrag, beginCardDrag, cancelCardDrag };
}
export type DockDrag = ReturnType<typeof useDockDrag>;
