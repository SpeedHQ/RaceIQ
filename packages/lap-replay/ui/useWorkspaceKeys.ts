import { useEffect, useRef } from "react";
import { visiblePageIndexes } from "./panel-dock";
import type { WorkspacePagePreset } from "./workspace-layout";
import type { DockDrag } from "./useDockDrag";
import type { DockEditing } from "./useDockEditing";
import type { PageDrag, PageRename } from "./useDockPages";
import type { WorkspaceLayoutStore } from "./useWorkspaceLayout";

/** Alt+digit picks a page; Escape ends the innermost drag, prompt, or edit. */
export function useWorkspaceKeys({ narrow, pagePresets, store: { desktopRef, editSnapshot }, goToPage, rename, pageDrag, dockDrag, edit }: {
  narrow: boolean;
  pagePresets: readonly WorkspacePagePreset[];
  store: WorkspaceLayoutStore;
  goToPage: (index: number) => void;
  rename: PageRename;
  pageDrag: PageDrag;
  dockDrag: DockDrag;
  edit: DockEditing;
}) {
  const escape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || rename.renamingRef.current !== null) return;
    const consume = () => { event.preventDefault(); event.stopPropagation(); };
    if (pageDrag.drag.current) { consume(); pageDrag.cancel(); return; }
    if (!editSnapshot.current) return;
    if (dockDrag.cardDrag.current) { event.preventDefault(); dockDrag.cancelCardDrag(); return; }
    if (dockDrag.tabDrag.current) { consume(); dockDrag.cancelTabDrag(); return; }
    if (edit.discarding) { consume(); edit.keepEditing(); return; }
    edit.cancelEdit();
  };
  const latest = useRef({ goToPage, escape });
  latest.current = { goToPage, escape };
  useEffect(() => {
    if (narrow) return;
    const onKey = (event: KeyboardEvent) => {
      // Alt+1 … Alt+9 are pages 1–9; Alt+0 is page 10, as on a keyboard's number row.
      const digit = /^Digit([0-9])$/.exec(event.code)?.[1];
      if (!digit || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input:not([type=range]), textarea, select, [contenteditable]:not([contenteditable=false])")) return;
      event.preventDefault();
      const pageIndex = visiblePageIndexes(desktopRef.current, pagePresets)[digit === "0" ? 9 : Number(digit) - 1];
      if (pageIndex !== undefined) latest.current.goToPage(pageIndex);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [narrow, pagePresets, desktopRef]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => latest.current.escape(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}
