import { useContext, useEffect, useRef } from "react";
import { m } from "@raceiq/client-platform/messages";
import { DockActionsContext, type DockAction } from "./dock-actions";
import { MAX_DOCK_PAGES, duplicatePage, movePage, removedPresets, restorePresets } from "./panel-dock";
import type { WorkspacePagePreset } from "./workspace-layout";
import { copiedPageName, type WorkspacePages } from "./workspace-pages";
import type { DockEditing } from "./useDockEditing";
import type { PageRename, PageUndo } from "./useDockPages";
import type { WorkspaceLayoutStore } from "./useWorkspaceLayout";

interface DockActionsInput {
  editing: boolean;
  narrow: boolean;
  pageLocked: boolean;
  customizable: boolean;
  pages: WorkspacePages;
  pagePresets: readonly WorkspacePagePreset[];
  store: WorkspaceLayoutStore;
  edit: DockEditing;
  rename: PageRename;
  undo: PageUndo;
  resetLayout: () => void;
}

/** Why a page cannot be edited or created right now; undefined when it can. */
function blockedReasons(narrow: boolean, pageLocked: boolean, pageCount: number): { create?: string; edit?: string } {
  if (narrow) return { create: m.spectate_dock_edit_narrow(), edit: m.spectate_dock_edit_narrow() };
  if (pageCount < MAX_DOCK_PAGES) return {};
  const limit = m.spectate_dock_page_limit({ max: MAX_DOCK_PAGES });
  return { create: limit, edit: pageLocked ? limit : undefined };
}

function dockActionsFor({ editing, narrow, pageLocked, customizable, pages, pagePresets, store, edit, rename, undo, resetLayout }: DockActionsInput): DockAction[] {
  if (editing || !customizable) return [];
  const { loaded, desktopLayout, desktopRef, applyDesktop } = store;
  const { activeIndex, tabs } = pages;
  const blocked = blockedReasons(narrow, pageLocked, pages.count);
  const position = tabs.findIndex((tab) => tab.index === activeIndex);
  const moveActive = (to: number | undefined) => { if (to !== undefined) applyDesktop(movePage(desktopRef.current, pagePresets, activeIndex, to)); };
  const duplicateActive = () => {
    if (narrow) return;
    rename.close();
    applyDesktop(duplicatePage(desktopRef.current, pagePresets, activeIndex, copiedPageName(tabs, activeIndex)));
  };
  return [
    { key: "dock-edit", label: m.spectate_dock_edit(), hint: blocked.edit, disabled: !!blocked.edit, onClick: edit.beginEdit },
    { key: "dock-page-add", label: m.spectate_dock_page_add(), hint: blocked.create, disabled: !!blocked.create, onClick: edit.beginNewPage },
    { key: "dock-page-rename", label: m.spectate_dock_page_rename(), hint: pageLocked ? m.spectate_dock_page_rename_builtin() : undefined, disabled: pageLocked, onClick: () => rename.start(activeIndex) },
    { key: "dock-page-duplicate", label: m.spectate_dock_page_duplicate(), hint: blocked.create, disabled: !!blocked.create, onClick: duplicateActive },
    { key: "dock-page-separator-edit", type: "separator" },
    { key: "dock-page-move-left", label: m.spectate_dock_page_move_left(), disabled: position <= 0, onClick: () => moveActive(tabs[position - 1]?.index) },
    { key: "dock-page-move-right", label: m.spectate_dock_page_move_right(), disabled: position < 0 || position >= tabs.length - 1, onClick: () => moveActive(tabs[position + 1]?.index) },
    { key: "dock-page-separator", type: "separator" },
    { key: "dock-reset-layout", label: m.spectate_dock_reset_layout(), disabled: !loaded, onClick: resetLayout },
    ...(removedPresets(desktopLayout, pagePresets).length ? [{ key: "dock-page-restore", label: m.spectate_dock_page_restore_all(), onClick: () => applyDesktop(restorePresets(desktopRef.current, pagePresets)) }] : []),
    { key: "dock-page-delete", label: m.spectate_dock_page_delete(), disabled: tabs.length <= 1, onClick: undo.deleteActive },
  ];
}

/** The page actions, published to the host's own menu when it provides one. */
export function useDockActions(input: DockActionsInput) {
  const publishActions = useContext(DockActionsContext);
  const dockActions = dockActionsFor(input);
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
  return { dockActions, published: !!publishActions };
}
