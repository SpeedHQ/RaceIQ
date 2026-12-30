import type { ReplayPanelPage } from "@raceiq/shared/platform/runtime/display-settings";
import { DEFAULT_WIDTH, MIN_SCENE_WIDTH, MIN_WIDTH, clampWidth, type SpectateWorkspacePanel } from "./workspace-layout";

/** Width a page of dock widgets leaves the scene before its rail stops growing past half the workspace. */
const WIDGET_PAGE_SCENE_WIDTH = 480;

export type SizedPanel = SpectateWorkspacePanel & { width: number };
export interface PanelColumn { id: string; width: number; panels: SizedPanel[] }
export interface WorkspaceGeometry {
  narrow: boolean;
  available: number;
  pinnedColumns: SizedPanel[];
  pinnedScale: number;
  panelTabs: SizedPanel[];
  columns: PanelColumn[];
  railMinimum: number;
  railMaximum: number;
  railWidth: number;
  shownRailWidth: number;
}

function dockedTabs(panels: readonly SpectateWorkspacePanel[], dockedIds: ReadonlySet<string>, layout: ReplayPanelPage, narrow: boolean, available: number): SizedPanel[] {
  const rank = (id: string) => {
    const position = layout.order?.indexOf(id) ?? -1;
    return position < 0 ? Number.MAX_SAFE_INTEGER : position;
  };
  return panels.filter((panel) => dockedIds.has(panel.id))
    .map((panel) => ({ ...panel, width: narrow ? available : clampWidth(layout.widths[panel.id] ?? panel.width ?? DEFAULT_WIDTH, available) }))
    .sort((a, b) => rank(a.id) - rank(b.id));
}

/** A column sits where its first member falls in page order; stacked members follow stack order. */
function stackedColumns(panelTabs: readonly SizedPanel[], stacks: ReplayPanelPage["stacks"]): PanelColumn[] {
  const columns: PanelColumn[] = [];
  const placed = new Set<string>();
  for (const panel of panelTabs) {
    if (placed.has(panel.id)) continue;
    const stack = stacks?.find((ids) => ids.includes(panel.id));
    const members = stack ? stack.map((id) => panelTabs.find((tab) => tab.id === id)).filter((tab): tab is SizedPanel => !!tab) : [panel];
    for (const member of members) placed.add(member.id);
    columns.push({ id: members[0]!.id, width: members[0]!.width, panels: members });
  }
  return columns;
}

function narrowColumnsToRail(columns: readonly PanelColumn[], contentWidth: number, railWidth: number) {
  const spare = contentWidth - columns.length * MIN_WIDTH;
  if (contentWidth <= railWidth || railWidth < columns.length * MIN_WIDTH || spare <= 0) return;
  const share = (railWidth - columns.length * MIN_WIDTH) / spare;
  for (const column of columns) column.width = Math.floor(MIN_WIDTH + Math.max(0, column.width - MIN_WIDTH) * share);
}

/** Widget columns the user never sized share the rail before it scrolls sideways. */
function fitWidgetColumns(columns: readonly PanelColumn[], widths: ReplayPanelPage["widths"], contentWidth: number, railWidth: number) {
  if (columns.length <= 1 || contentWidth <= railWidth || columns.some((column) => widths[column.id] !== undefined)) return;
  const fitted = Math.max(MIN_WIDTH, Math.floor(railWidth / columns.length));
  for (const column of columns) column.width = Math.min(column.width, fitted);
}

export function workspaceGeometry({ panels, dockedIds, layout, pinnedWidths, narrow, available, fitsRail = false }: {
  panels: readonly SpectateWorkspacePanel[];
  dockedIds: ReadonlySet<string>;
  layout: ReplayPanelPage;
  pinnedWidths: ReplayPanelPage["widths"];
  narrow: boolean;
  available: number;
  fitsRail?: boolean;
}): WorkspaceGeometry {
  const panelTabs = dockedTabs(panels, dockedIds, layout, narrow, available);
  if (narrow) {
    const railWidth = panelTabs.length ? available : 0;
    return { narrow, available, pinnedColumns: [], pinnedScale: 1, panelTabs, columns: [], railMinimum: Math.min(MIN_WIDTH, Math.max(0, available)), railMaximum: Math.max(0, available), railWidth, shownRailWidth: Math.round(railWidth) };
  }
  const pinnedColumns = panels.filter((panel) => panel.pinned && panel.open)
    .map((panel) => ({ ...panel, width: clampWidth(pinnedWidths[panel.id] ?? panel.width ?? DEFAULT_WIDTH, available) }));
  // Pinned panels narrow the scene and rail together, like a narrower page, instead of taking width from the scene alone.
  const pinnedScale = available > 0 ? Math.max(0, available - pinnedColumns.reduce((total, panel) => total + panel.width, 0)) / available : 1;
  const columns = stackedColumns(panelTabs, layout.stacks);
  const railMaximum = Math.max(0, available - Math.min(MIN_SCENE_WIDTH, available * 0.5));
  const railMinimum = Math.min(MIN_WIDTH, railMaximum);
  const railWidth = sizeRail(columns, layout, available, railMinimum, railMaximum);
  if (fitsRail) narrowColumnsToRail(columns, columns.reduce((total, column) => total + column.width, 0), railWidth);
  return { narrow, available, pinnedColumns, pinnedScale, panelTabs, columns, railMinimum, railMaximum, railWidth, shownRailWidth: Math.round(railWidth * pinnedScale) };
}

/** Returns the rail width and fits the columns to it. */
function sizeRail(columns: readonly PanelColumn[], layout: ReplayPanelPage, available: number, railMinimum: number, railMaximum: number): number {
  if (!columns.length) return 0;
  const contentWidth = columns.reduce((total, column) => total + column.width, 0);
  // A page made only of dock widgets is a dashboard: its rail takes the width its columns ask for while the scene keeps a usable share.
  const widgetPage = columns.every((column) => column.panels.every((panel) => panel.minHeight));
  const defaultRail = Math.min(contentWidth, Math.floor(widgetPage ? Math.max(available * 0.5, available - WIDGET_PAGE_SCENE_WIDTH) : available * 0.5));
  const railWidth = Math.round(Math.min(railMaximum, Math.max(Math.min(railMinimum, available * 0.5), layout.railWidth ?? defaultRail)));
  if (columns.length === 1) columns[0]!.width = railWidth;
  if (widgetPage) fitWidgetColumns(columns, layout.widths, contentWidth, railWidth);
  return railWidth;
}
