import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { m } from "@raceiq/client-platform/messages";
import { useDockWidgets, type DockWidgetsInput } from "./dock-widgets/useDockWidgets";
import { CLASSIC_PRESET, dockedPanelIds, removeFromDock } from "./panel-dock";
import { COMPARE_LAYOUT, EMPTY_LAYOUT, type SpectateWorkspacePanel, type WorkspacePagePreset } from "./workspace-layout";
import { dockedPage, type PanelDrop } from "./workspace-moves";
import { useDockActions } from "./useDockActions";
import { useDockDrag } from "./useDockDrag";
import { useDockEditing } from "./useDockEditing";
import { pageNavigator, useClippedPages, usePageDrag, usePageRename, usePageUndo } from "./useDockPages";
import { useWorkspaceKeys } from "./useWorkspaceKeys";
import { useDockHidden, useWorkspaceLayout, useWorkspaceViewport } from "./useWorkspaceLayout";
import { useWorkspaceResize } from "./useWorkspaceResize";
import { DesktopDock, PhoneDock, type WorkspaceDockProps } from "./WorkspaceDock";
import { PageUndoToast, WorkspaceDrawer } from "./WorkspaceDrawer";
import { WorkspaceHeader } from "./WorkspaceHeader";
import { workspaceLook } from "./workspace-look";
import { showsEmptyPage, workspaceView } from "./workspace-view";

export type { WorkspacePagePreset } from "./workspace-layout";

const NO_PAGE_PRESETS: readonly WorkspacePagePreset[] = [];

/** The session's panels joined by its dock widgets, and the premade pages built from both. */
function useWorkspacePanels(basePanels: readonly SpectateWorkspacePanel[], dock: DockWidgetsInput | undefined, extraPresets: readonly WorkspacePagePreset[]) {
  const dockWidgets = useDockWidgets(dock);
  const panels: readonly SpectateWorkspacePanel[] = dockWidgets.panels.length ? [...basePanels, ...dockWidgets.panels] : basePanels;
  const classicDocked = dockedPanelIds({ widths: {}, railWidth: null }, basePanels.filter((panel) => !panel.pinned)).join("\n");
  const pagePresets: readonly WorkspacePagePreset[] = useMemo(() => [
    extraPresets.find((preset) => preset.id === CLASSIC_PRESET) ?? { id: CLASSIC_PRESET, label: m.spectate_dock_page_classic(), docked: classicDocked ? classicDocked.split("\n") : [] },
    ...dockWidgets.presets,
    ...extraPresets.filter((preset) => preset.id !== CLASSIC_PRESET),
  ], [classicDocked, dockWidgets.presets, extraPresets]);
  return { panels, pagePresets, dockWidgets };
}

/** Docked means shown: a panel is open exactly when the active page docks it. */
function useDockedPanelsOpen(panels: readonly SpectateWorkspacePanel[], dockedIds: ReadonlySet<string>) {
  useEffect(() => {
    for (const panel of panels) {
      const docked = dockedIds.has(panel.id);
      if (!panel.pinned && panel.open !== docked) panel.toggle(docked);
    }
  });
}

/** One header names the section for every section widget on the page, instead of each widget repeating it. */
function pageKey(panelTabs: readonly SpectateWorkspacePanel[], { scope }: ReturnType<typeof useDockWidgets>): Pick<WorkspaceDockProps, "scoped" | "keySlot"> {
  if (scope && panelTabs.some((panel) => panel.scoped)) return { scoped: true, keySlot: scope };
  return { scoped: false, keySlot: null };
}

/** A fixed workspace keeps its layout apart from the one the driver customized. */
function layoutSource(storageKey: string, customizable: boolean, dock: DockWidgetsInput | undefined) {
  return { storageKey: customizable ? storageKey : `${storageKey}-fixed`, defaultLayout: dock?.pair.b ? COMPARE_LAYOUT : EMPTY_LAYOUT };
}

function HeaderSlot({ target, narrow, children }: { target: HTMLDivElement | null | undefined; narrow: boolean; children: ReactNode }) {
  return target && !narrow ? createPortal(children, target) : <div className={workspaceLook.headerRow}>{children}</div>;
}

function WorkspaceScene({ narrow, drawer, children }: { narrow: boolean; drawer: ReactNode; children: ReactNode }) {
  return <main className={`relative isolate flex min-h-0 min-w-0 flex-col overflow-hidden bg-app-bg ${narrow ? "h-[max(16rem,min(42rem,60svh))] flex-none max-sm:has-[[data-spectate-overview]]:h-auto" : "flex-1"}`}>
    {children}
    {drawer}
  </main>;
}

/** Shared scene, resizable right rail, and independently sized panels that can share a column. */
export function SpectateWorkspace({ children, panels: basePanels, panelHeaderTarget, storageKey, dock, pagePresets: extraPresets = NO_PAGE_PRESETS, onPageSelected, customizable = true }: {
  children: ReactNode;
  panels: readonly SpectateWorkspacePanel[];
  panelHeaderTarget?: HTMLDivElement | null;
  storageKey: string;
  dock?: DockWidgetsInput;
  /** Premade pages built from the session's own panels, offered after the dock-widget pages. One with the Classic id replaces that first page. */
  pagePresets?: readonly WorkspacePagePreset[];
  /** The driver picked a page; restored layouts do not call it. */
  onPageSelected?: (presetId: string | undefined) => void;
  /** Whether the driver can add, change and reorder pages. */
  customizable?: boolean;
}) {
  const { panels, pagePresets, dockWidgets } = useWorkspacePanels(basePanels, dock, extraPresets);
  const phoneDock = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(false);
  const [status, setStatus] = useState("");
  const store = useWorkspaceLayout({ ...layoutSource(storageKey, customizable, dock), panels, pagePresets });
  const { desktopLayout, persistLayout } = store;
  const { root, narrow, available } = useWorkspaceViewport();
  const [dockHidden, setDockHidden] = useDockHidden(storageKey);
  const { layout, pages, pageLocked, editActive, dockable, dockedIds, geometry } = workspaceView({ panels, pagePresets, desktopLayout, narrow, available, editing, dockHidden });
  useDockedPanelsOpen(panels, dockedIds);

  const panelLabel = (id: string) => panels.find((panel) => panel.id === id)?.label ?? id;
  const dockPanel = (id: string, drop: PanelDrop) => {
    persistLayout(dockedPage(layout, dockable, geometry, id, drop));
    setStatus(m.spectate_dock_added({ panel: panelLabel(id) }));
  };
  const undockPanel = (id: string) => {
    persistLayout(removeFromDock(layout, dockable, id));
    setStatus(m.spectate_dock_removed({ panel: panelLabel(id) }));
  };

  const resize = useWorkspaceResize({ layout, geometry, store });
  const dockDrag = useDockDrag({ layout, geometry, persistLayout, dockPanel });
  const rename = usePageRename({ pages, pagePresets, store });
  const edit = useDockEditing({ root, editing, setEditing, store, pages, pagePresets, narrow, pageLocked, closeRename: rename.close, cancelCardDrag: dockDrag.cancelCardDrag, showDock: () => setDockHidden(false) });
  const goToPage = pageNavigator({ narrow, pagePresets, store, dockHidden, setDockHidden, closeRename: rename.close, phoneDock, onPageSelected });
  const { strip, clippedPages } = useClippedPages({ pages, narrow, panelHeaderTarget, renaming: rename.renaming });
  const pageDrag = usePageDrag({ strip, pagePresets, store, enabled: customizable });
  useWorkspaceKeys({ narrow, pagePresets, store, goToPage, rename, pageDrag, dockDrag, edit });
  const undo = usePageUndo({ pages, pagePresets, store, closeRename: rename.close });
  const resetLayout = () => {
    resize.cancelResize();
    dockDrag.cancelTabDrag();
    pageDrag.cancel();
    rename.close();
    store.resetLayout();
    setStatus(m.spectate_dock_reset_done());
  };
  const { dockActions, published } = useDockActions({ editing, narrow, pageLocked, customizable, pages, pagePresets, store, edit, rename, undo, resetLayout });

  const header = <WorkspaceHeader strip={strip} clippedPages={clippedPages} pages={pages} panels={panels} narrow={narrow} editing={editing} editActive={editActive}
    rename={rename} pageDrag={pageDrag} goToPage={goToPage} dockHidden={dockHidden} setDockHidden={setDockHidden} menuActions={published || !customizable ? null : dockActions} />;
  const dockProps: WorkspaceDockProps = {
    geometry, activePreset: pages.activePreset, ...pageKey(geometry.panelTabs, dockWidgets),
    emptyPage: showsEmptyPage(geometry, { narrow, editing, dockHidden }),
    onEdit: customizable ? edit.beginEdit : undefined,
    controls: { editActive, dockDrag, onUndock: undockPanel },
  };
  return <div ref={root} className="relative flex min-h-[32rem] w-full flex-1 flex-col overflow-hidden bg-app-bg @5xl/workspace:min-h-0"
    data-spectate-workspace="" data-spectate-view="" data-panel-width={geometry.railWidth} data-panel-collapsed={!panels.some((panel) => panel.collapseOnNarrow && panel.open)}>
    <HeaderSlot target={panelHeaderTarget} narrow={narrow}>{header}</HeaderSlot>
    <div className={`relative flex min-h-0 flex-1 ${narrow ? "flex-col overflow-y-auto" : "overflow-hidden"}`}>
      <WorkspaceScene narrow={narrow} drawer={editActive && <WorkspaceDrawer panels={panels} dockedIds={dockedIds} edit={edit} onAdd={(id) => dockPanel(id, { target: null })} onCardPointerDown={dockDrag.beginCardDrag} />}>
        {children}
      </WorkspaceScene>
      {narrow
        ? <PhoneDock {...dockProps} dockRef={phoneDock} pinned={panels.filter((panel) => panel.pinned && panel.open)} />
        : <DesktopDock {...dockProps} resize={resize} />}
    </div>
    {undo.deletedName !== undefined && <PageUndoToast name={undo.deletedName} undo={undo} />}
    <div data-dock-status="" role="status" aria-live="polite" className="sr-only">{status}</div>
  </div>;
}
