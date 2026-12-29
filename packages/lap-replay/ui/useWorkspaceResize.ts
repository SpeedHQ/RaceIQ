import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { ReplayPanelPage } from "@raceiq/shared/platform/runtime/display-settings";
import { clampWidth } from "./workspace-layout";
import type { WorkspaceGeometry } from "./workspace-geometry";
import type { WorkspaceLayoutStore } from "./useWorkspaceLayout";

const MIN_STACK_HEIGHT = 96;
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
interface PinnedResize {
  pointer: number;
  startX: number;
  id: string;
  width: number;
}

function resizedPage(layout: ReplayPanelPage, { pinnedScale, available, railMinimum, railMaximum }: WorkspaceGeometry, drag: ResizeDrag, delta: number): ReplayPanelPage {
  const ids = Object.keys(drag.widths);
  if (drag.left) {
    const width = clampWidth(drag.widths[drag.left]! + delta / pinnedScale, available);
    return { ...layout, railWidth: drag.railWidth, railPanels: ids, widths: { ...layout.widths, ...drag.widths, [drag.left]: width } };
  }
  const target = Math.max(railMinimum, Math.min(railMaximum, drag.railWidth - delta / pinnedScale));
  const widths = { ...layout.widths };
  let remaining = target - Object.values(drag.widths).reduce((total, width) => total + width, 0);
  if (ids.length > 1 && remaining > 0) {
    for (let index = 0; index < ids.length; index++) {
      const id = ids[index]!, extra = Math.floor(remaining / (ids.length - index));
      widths[id] = drag.widths[id]! + extra;
      remaining -= extra;
    }
  }
  return { ...layout, railWidth: target, railPanels: ids, widths };
}
function restackedPage(layout: ReplayPanelPage, drag: StackResize, delta: number): ReplayPanelPage | null {
  const total = drag.upperHeight + drag.lowerHeight;
  if (total <= 0) return null;
  const minimum = Math.min(MIN_STACK_HEIGHT, total / 2);
  const upperHeight = Math.min(total - minimum, Math.max(minimum, drag.upperHeight + delta));
  const upperWeight = drag.weight * upperHeight / total;
  return { ...layout, heights: { ...layout.heights, [drag.upper]: upperWeight, [drag.lower]: drag.weight - upperWeight } };
}
function capturePointer(event: PointerEvent<HTMLDivElement>) {
  event.preventDefault();
  event.currentTarget.setPointerCapture(event.pointerId);
}
/** Pixels an arrow key moves a separator, or 0 for any other key. */
function keyboardStep(event: KeyboardEvent<HTMLDivElement>, backward: string, forward: string) {
  if (event.key !== backward && event.key !== forward) return 0;
  event.preventDefault();
  event.stopPropagation();
  return event.key === backward ? -20 : 20;
}

/** Event handlers for the separators that size the rail, its columns, stacked panels, and pinned columns. */
export function useWorkspaceResize({ layout, geometry, store }: { layout: ReplayPanelPage; geometry: WorkspaceGeometry; store: WorkspaceLayoutStore }) {
  const { desktopRef, panelsRef, applyDesktop, persistLayout, flushLayout } = store;
  const { columns, available, railWidth } = geometry;
  const drag = useRef<ResizeDrag | null>(null);
  const stackDrag = useRef<StackResize | null>(null);
  const pinnedDrag = useRef<PinnedResize | null>(null);
  const weightOf = (id: string) => layout.heights?.[id] ?? panelsRef.current.find((panel) => panel.id === id)?.grow ?? 1;

  const releaseHandlers = (active: { current: { pointer: number } | null }) => {
    const release = (event: PointerEvent<HTMLDivElement>) => {
      if (active.current?.pointer !== event.pointerId) return;
      active.current = null;
      flushLayout();
    };
    return { onPointerUp: release, onPointerCancel: release, onLostPointerCapture: release };
  };

  const snapshot = (pointer: number, startX: number, left?: string): ResizeDrag => ({
    pointer, startX, railWidth, left,
    widths: Object.fromEntries(columns.map((column) => [column.id, column.width])),
  });
  const moveColumns = (event: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (Object.keys(current.widths).some((id) => !panelsRef.current.some((panel) => panel.id === id && panel.open))) {
      drag.current = null;
      return;
    }
    persistLayout(resizedPage(layout, geometry, current, event.clientX - current.startX), false);
  };
  /** Sizes the column `left`, or the whole rail without one. */
  const columnHandlers = (left?: string) => ({
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      capturePointer(event);
      drag.current = snapshot(event.pointerId, event.clientX, left);
    },
    onPointerMove: moveColumns,
    ...releaseHandlers(drag),
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      const step = keyboardStep(event, "ArrowLeft", "ArrowRight");
      if (step) persistLayout(resizedPage(layout, geometry, snapshot(0, 0, left), step));
    },
  });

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
  const applyStackResize = (current: StackResize, delta: number, commit: boolean) => {
    const next = restackedPage(layout, current, delta);
    if (next) persistLayout(next, commit);
  };
  const stackHandlers = (upper: string, lower: string) => ({
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      const current = stackSnapshot(event.currentTarget, event.pointerId, event.clientY, upper, lower);
      if (!current) return;
      capturePointer(event);
      stackDrag.current = current;
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      const current = stackDrag.current;
      if (current?.pointer === event.pointerId) applyStackResize(current, event.clientY - current.startY, false);
    },
    ...releaseHandlers(stackDrag),
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      const step = keyboardStep(event, "ArrowUp", "ArrowDown");
      const current = step ? stackSnapshot(event.currentTarget, 0, 0, upper, lower) : null;
      if (current) applyStackResize(current, step, true);
    },
  });

  // A pinned column's width is stored on page 1 so it stays the same on every page.
  const resizePinned = (id: string, width: number, commit = true) =>
    applyDesktop({ ...desktopRef.current, widths: { ...desktopRef.current.widths, [id]: clampWidth(width, available) } }, commit);
  const pinnedHandlers = (id: string, width: number) => ({
    onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
      capturePointer(event);
      pinnedDrag.current = { pointer: event.pointerId, startX: event.clientX, id, width };
    },
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      const current = pinnedDrag.current;
      if (current?.pointer === event.pointerId) resizePinned(current.id, current.width - (event.clientX - current.startX), false);
    },
    ...releaseHandlers(pinnedDrag),
    onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
      const step = keyboardStep(event, "ArrowLeft", "ArrowRight");
      if (step) resizePinned(id, width - step);
    },
  });

  const cancelResize = () => {
    drag.current = null;
    stackDrag.current = null;
    pinnedDrag.current = null;
  };

  return { weightOf, columnHandlers, stackHandlers, pinnedHandlers, cancelResize };
}
export type WorkspaceResize = ReturnType<typeof useWorkspaceResize>;
