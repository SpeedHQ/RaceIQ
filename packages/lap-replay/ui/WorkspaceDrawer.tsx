import { useId, type KeyboardEvent, type PointerEvent } from "react";
import { m } from "@raceiq/client-platform/messages";
import { SpectateDockCatalog } from "./SpectateDockCatalog";
import type { SpectateWorkspacePanel } from "./workspace-layout";
import type { DockEditing } from "./useDockEditing";
import type { PageUndo } from "./useDockPages";

function trapDiscardTab(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "Tab") return;
  const buttons = event.currentTarget.querySelectorAll<HTMLElement>("button");
  const first = buttons[0], last = buttons[buttons.length - 1];
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
}

function DiscardPrompt({ edit }: { edit: DockEditing }) {
  const promptId = useId();
  return <div className="absolute inset-0 z-10 flex items-center justify-center bg-app-bg/80 p-4">
    <div data-dock-discard="" role="alertdialog" aria-modal="true" aria-labelledby={`${promptId}-title`} aria-describedby={`${promptId}-body`} onKeyDown={trapDiscardTab}
      className="flex w-full flex-col gap-3 rounded-lg border border-app-border bg-app-surface p-4 shadow-lg">
      <h2 id={`${promptId}-title`} className="text-app-label font-semibold text-app-text">{m.spectate_dock_discard_title()}</h2>
      <p id={`${promptId}-body`} className="text-app-detail text-app-text-secondary">{m.spectate_dock_discard_body()}</p>
      <div className="flex justify-end gap-2">
        <button ref={edit.keepButton} data-dock-discard-keep="" type="button" onClick={edit.keepEditing}
          className="flex h-8 items-center rounded-md bg-app-accent/10 px-3 text-app-label font-medium text-app-accent focus-visible:outline-2 focus-visible:outline-app-accent">{m.spectate_dock_discard_keep()}</button>
        <button data-dock-discard-confirm="" type="button" onClick={edit.leaveEdit}
          className="flex h-8 items-center rounded-md px-3 text-app-label text-app-text-secondary hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">{m.spectate_dock_discard_confirm()}</button>
      </div>
    </div>
  </div>;
}

/** The catalog of panels the edited page does not show yet. */
export function WorkspaceDrawer({ panels, dockedIds, edit, onAdd, onCardPointerDown }: {
  panels: readonly SpectateWorkspacePanel[];
  dockedIds: ReadonlySet<string>;
  edit: DockEditing;
  onAdd: (id: string) => void;
  onCardPointerDown: (id: string, event: PointerEvent<HTMLElement>) => void;
}) {
  return <div data-dock-drawer="" className="absolute inset-y-0 right-0 z-[70] w-[min(22rem,100%)] border-l border-app-border bg-app-bg">
    <SpectateDockCatalog
      entries={panels.filter((panel) => !dockedIds.has(panel.id) && !panel.pinned).map((panel) => ({ id: panel.id, label: panel.label, category: panel.category ?? "panels", preview: panel.content }))}
      onAdd={onAdd}
      onCancel={edit.cancelEdit} onDone={edit.finishEdit} onCardPointerDown={onCardPointerDown} />
    {edit.discarding && <DiscardPrompt edit={edit} />}
  </div>;
}

export function PageUndoToast({ name, undo }: { name: string; undo: PageUndo }) {
  return <div role="status" data-dock-page-undo="" className="absolute bottom-3 right-3 z-[80] flex max-w-[min(24rem,calc(100%-1.5rem))] items-center gap-2 rounded-lg border border-app-border bg-app-surface px-3 py-2 text-app-label text-app-text-secondary shadow-lg"
    onMouseEnter={() => undo.setPaused(true)} onMouseLeave={() => undo.setPaused(false)}
    onFocus={() => undo.setPaused(true)} onBlur={() => undo.setPaused(false)}>
    <span className="min-w-0 flex-1">{m.spectate_dock_page_deleted({ name })}</span>
    <button data-dock-page-undo-action="" type="button" onClick={undo.restore}
      className="flex h-7 shrink-0 items-center rounded-md px-2 font-medium text-app-accent hover:bg-app-accent/10 focus-visible:outline-2 focus-visible:outline-app-accent">{m.spectate_dock_undo()}</button>
  </div>;
}
