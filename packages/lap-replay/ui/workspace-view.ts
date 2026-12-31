import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
import { dockedPanelIds, pageLayout } from "./panel-dock";
import { workspaceGeometry, type WorkspaceGeometry } from "./workspace-geometry";
import type { SpectateWorkspacePanel, WorkspacePagePreset } from "./workspace-layout";
import { workspacePages } from "./workspace-pages";

interface WorkspaceViewInput {
  panels: readonly SpectateWorkspacePanel[];
  pagePresets: readonly WorkspacePagePreset[];
  desktopLayout: ReplayPanelLayout;
  narrow: boolean;
  available: number;
  editing: boolean;
  dockHidden: boolean;
}

/** The active page as it shows now: its layout, the panels it docks and their sizes. */
export function workspaceView({ panels, pagePresets, desktopLayout, narrow, available, editing, dockHidden }: WorkspaceViewInput) {
  const layout = pageLayout(desktopLayout, pagePresets);
  const pages = workspacePages(desktopLayout, pagePresets, narrow);
  const pageLocked = !!layout.preset;
  const editActive = editing && !narrow && !pageLocked;
  const dockable = panels.filter((panel) => !panel.pinned);
  // Hiding the dock closes its panels so the scene takes the full width; editing always shows it.
  const dockShown = narrow || editing || !dockHidden;
  const dockedIds = new Set(dockShown ? dockedPanelIds(layout, dockable) : []);
  const geometry = workspaceGeometry({ panels, dockedIds, layout, pinnedWidths: desktopLayout.widths, narrow, available, fitsRail: pages.activePreset?.fitsRail });
  return { layout, pages, pageLocked, editActive, dockable, dockedIds, geometry };
}

export function showsEmptyPage({ panelTabs }: WorkspaceGeometry, { narrow, editing, dockHidden }: Pick<WorkspaceViewInput, "narrow" | "editing" | "dockHidden">) {
  return !editing && panelTabs.length === 0 && (narrow || !dockHidden);
}
