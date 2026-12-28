import type { ReplayPanelPage } from "@raceiq/shared/platform/runtime/display-settings";
import { addToDock } from "./panel-dock";
import type { SpectateWorkspacePanel } from "./workspace-layout";
import type { PanelColumn, WorkspaceGeometry } from "./workspace-geometry";

export type StackPosition = "above" | "below";
export interface PanelDrop {
  target: string | null;
  position?: StackPosition;
}
export interface TabDrop extends PanelDrop {
  source: string;
  /** A drop beside the pinned panel lands after the last tab of its group, which sits before the pinned panel. */
  placeAfter?: boolean;
}

function withoutPanel(stacks: ReplayPanelPage["stacks"], id: string) {
  return (stacks ?? []).map((stack) => stack.filter((item) => item !== id)).filter((stack) => stack.length > 1);
}
function stackBeside(stacks: ReplayPanelPage["stacks"], source: string, target: string, position: StackPosition) {
  const next = withoutPanel(stacks, source);
  const index = next.findIndex((stack) => stack.includes(target));
  const stack = index < 0 ? [target] : [...next[index]!];
  stack.splice(stack.indexOf(target) + (position === "below" ? 1 : 0), 0, source);
  if (index < 0) next.push(stack);
  else next[index] = stack;
  return next;
}
function canReorder({ panelTabs }: WorkspaceGeometry, source: string, target: string | null): target is string {
  return !!target && source !== target && panelTabs.some((panel) => panel.id === source) && panelTabs.some((panel) => panel.id === target);
}

/** Moves a panel beside the target's column; a stacked panel leaves its stack to become its own column. */
export function reorderedPage(layout: ReplayPanelPage, geometry: WorkspaceGeometry, source: string, { target, placeAfter }: TabDrop): ReplayPanelPage | null {
  if (!canReorder(geometry, source, target)) return null;
  const { columns, panelTabs } = geometry;
  const display = columns.flatMap((column) => column.panels.map((panel) => panel.id));
  const after = placeAfter ?? display.indexOf(source) < display.indexOf(target);
  const anchors = columns.find((column) => column.panels.some((panel) => panel.id === target))?.panels.map((panel) => panel.id).filter((id) => id !== source) ?? [target];
  const order = panelTabs.map((panel) => panel.id).filter((id) => id !== source);
  const positions = anchors.map((id) => order.indexOf(id));
  order.splice(after ? Math.max(...positions) + 1 : Math.min(...positions), 0, source);
  return { ...layout, order, stacks: withoutPanel(layout.stacks, source) };
}
/** Snaps a panel above or below another so both share its column. */
export function stackedPage(layout: ReplayPanelPage, geometry: WorkspaceGeometry, source: string, { target, position }: PanelDrop): ReplayPanelPage | null {
  if (geometry.narrow || !position || !canReorder(geometry, source, target)) return null;
  const order = geometry.panelTabs.map((panel) => panel.id).filter((id) => id !== source);
  order.splice(order.indexOf(target) + 1, 0, source);
  return { ...layout, order, stacks: stackBeside(layout.stacks, source, target, position) };
}

function placeDocked(stacks: ReplayPanelPage["stacks"], { columns, panelTabs }: WorkspaceGeometry, id: string, { target, position }: PanelDrop): Pick<ReplayPanelPage, "order" | "stacks"> {
  const order = panelTabs.map((panel) => panel.id).filter((item) => item !== id);
  if (!target || !order.includes(target)) return { order: [...order, id], stacks };
  if (position) {
    order.splice(order.indexOf(target) + 1, 0, id);
    return { order, stacks: stackBeside(stacks, id, target, position) };
  }
  const anchors = columns.find((column) => column.id === target)?.panels.map((panel) => panel.id) ?? [target];
  order.splice(Math.max(...anchors.map((anchor) => order.indexOf(anchor))) + 1, 0, id);
  return { order, stacks };
}
export function dockedPage(layout: ReplayPanelPage, dockable: readonly SpectateWorkspacePanel[], geometry: WorkspaceGeometry, id: string, drop: PanelDrop): ReplayPanelPage {
  const base = addToDock(layout, dockable, id);
  const columnIds = geometry.columns.map((column) => column.id);
  const newColumns = drop.target && drop.position ? columnIds : [...columnIds, id];
  const restoresResizedPanels = layout.railPanels?.length === newColumns.length && newColumns.every((column) => layout.railPanels!.includes(column));
  const resetsRail = newColumns.length > columnIds.length && newColumns.length > 1 && !restoresResizedPanels;
  return { ...base, ...placeDocked(base.stacks, geometry, id, drop), railWidth: resetsRail ? null : base.railWidth };
}

function rowPosition(row: HTMLElement, y: number): StackPosition {
  const box = row.getBoundingClientRect();
  return y < box.top + box.height / 2 ? "above" : "below";
}
const headerAt = (element: Element | null) => element?.closest<HTMLElement>("[data-panel-header]:not([data-panel-inline])");
const rowAt = (element: Element | null) => element?.closest<HTMLElement>("[data-panel-drop]");

function rowDropAt(geometry: WorkspaceGeometry, source: string, element: Element | null, y: number): TabDrop {
  const row = rowAt(element);
  const target = row?.dataset.panelDrop ?? null;
  if (!row || geometry.narrow || !canReorder(geometry, source, target)) return { source, target: null };
  return { source, target, position: rowPosition(row, y) };
}
/** Where a dragged title bar would land. */
export function tabDropAt(geometry: WorkspaceGeometry, source: string, x: number, y: number): TabDrop {
  const element = document.elementFromPoint(x, y);
  if (element?.closest("[data-panel-pinned]")) {
    const edge = geometry.columns.at(-1)?.panels.at(-1)?.id ?? null;
    return { source, target: canReorder(geometry, source, edge) ? edge : null, placeAfter: true };
  }
  const header = headerAt(element);
  if (!header) return rowDropAt(geometry, source, element, y);
  const target = header.dataset.panelHeader ?? null;
  return { source, target: canReorder(geometry, source, target) ? target : null };
}

function cardDropOn(columns: readonly PanelColumn[], id: string, element: Element, y: number): PanelDrop | null {
  const header = headerAt(element);
  if (header) {
    const target = header.dataset.panelHeader ?? null;
    return { target: columns.some((column) => column.id === target) ? target : null };
  }
  const row = rowAt(element);
  const target = row?.dataset.panelDrop;
  return row && target && target !== id ? { target, position: rowPosition(row, y) } : null;
}
/** Where a dragged catalog card would land; null outside the dock. */
export function cardDropAt(columns: readonly PanelColumn[], id: string, x: number, y: number): PanelDrop | null {
  let inRail = false;
  for (const element of document.elementsFromPoint(x, y)) {
    if (element.closest("[data-dock-catalog]")) return null;
    const drop = cardDropOn(columns, id, element, y);
    if (drop) return drop;
    if (element.closest("[data-panel-rail], [data-panel-pinned]")) inRail = true;
  }
  return inRail ? { target: null } : null;
}
