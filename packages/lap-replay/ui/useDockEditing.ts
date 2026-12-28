import { useEffect, useRef, useState, type RefObject } from "react";
import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
import { addPage, duplicatePage } from "./panel-dock";
import type { WorkspacePagePreset } from "./workspace-layout";
import { copiedPageName, newPageName, type WorkspacePages } from "./workspace-pages";
import type { WorkspaceLayoutStore } from "./useWorkspaceLayout";

/** The edit session: changes apply live and are saved on finish or restored on discard. */
export function useDockEditing({ root, editing, setEditing, store, pages, pagePresets, narrow, pageLocked, closeRename, cancelCardDrag, showDock }: {
  root: RefObject<HTMLDivElement | null>;
  editing: boolean;
  setEditing: (editing: boolean) => void;
  store: WorkspaceLayoutStore;
  pages: WorkspacePages;
  pagePresets: readonly WorkspacePagePreset[];
  narrow: boolean;
  pageLocked: boolean;
  closeRename: () => void;
  cancelCardDrag: () => void;
  showDock: () => void;
}) {
  const { desktopRef, editSnapshot, applyDesktop, commitDesktop } = store;
  const [discarding, setDiscarding] = useState(false);
  const keepButton = useRef<HTMLButtonElement>(null);

  const endSession = () => {
    editSnapshot.current = null;
    closeRename();
    setDiscarding(false);
    setEditing(false);
  };
  const finishEdit = () => {
    if (!editSnapshot.current) return;
    endSession();
    commitDesktop(desktopRef.current);
  };
  const leaveEdit = () => {
    const snapshot = editSnapshot.current;
    if (!snapshot) return;
    cancelCardDrag();
    endSession();
    applyDesktop(snapshot.restore, false);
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
  const startEdit = (restore: ReplayPanelLayout, baseline: ReplayPanelLayout) => {
    editSnapshot.current = { restore, baseline };
    closeRename();
    setDiscarding(false);
    applyDesktop(baseline);
    showDock();
    setEditing(true);
  };
  const beginEdit = () => {
    if (narrow || editSnapshot.current) return;
    const before = desktopRef.current;
    const baseline = pageLocked ? duplicatePage(before, pagePresets, pages.activeIndex, copiedPageName(pages.tabs, pages.activeIndex)) : before;
    if (pageLocked && baseline === before) return;
    startEdit(before, baseline);
  };
  const beginNewPage = () => {
    if (narrow || editSnapshot.current) return;
    const before = desktopRef.current;
    const baseline = addPage(before, pagePresets, newPageName(pages.tabs));
    if (baseline !== before) startEdit(before, baseline);
  };

  const leaveRef = useRef(leaveEdit);
  leaveRef.current = leaveEdit;
  useEffect(() => {
    if ((narrow || pageLocked) && editing) leaveRef.current();
  }, [narrow, pageLocked, editing]);
  useEffect(() => {
    if (discarding) keepButton.current?.focus();
  }, [discarding]);

  return { discarding, keepButton, finishEdit, leaveEdit, cancelEdit, keepEditing, beginEdit, beginNewPage };
}
export type DockEditing = ReturnType<typeof useDockEditing>;
