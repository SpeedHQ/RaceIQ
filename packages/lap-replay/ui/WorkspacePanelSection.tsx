import { X } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import type { SpectateWorkspacePanel } from "./workspace-layout";
import type { TabDrop } from "./workspace-moves";
import type { DockDrag } from "./useDockDrag";
import { workspaceLook } from "./workspace-look";

/** What every title bar needs to be dragged, dropped on, or removed. */
export interface TitleBarControls {
  editActive: boolean;
  dockDrag: DockDrag;
  onUndock: (id: string) => void;
}

function dropClass(tabDrop: TabDrop | null, id: string) {
  return `${tabDrop?.target === id && !tabDrop.position ? "bg-app-accent/10" : ""} ${tabDrop?.source === id ? "opacity-60" : ""}`;
}

function PanelTitleBar({ panel, inline, controls: { editActive, dockDrag, onUndock } }: { panel: SpectateWorkspacePanel; inline: boolean; controls: TitleBarControls }) {
  const dockedPanel = !panel.pinned;
  const draggable = editActive && dockedPanel;
  return <div data-panel-titlebar={panel.id} data-panel-header={dockedPanel ? panel.id : undefined} data-panel-inline={dockedPanel && inline ? "" : undefined}
    className={`${workspaceLook.titleBar} ${inline ? workspaceLook.titleBarInline : ""} ${draggable ? `cursor-grab touch-none select-none ${workspaceLook.titleBarDraggable} active:cursor-grabbing` : workspaceLook.titleBarIdle} ${dropClass(dockDrag.tabDrop, panel.id)}`}
    {...(draggable ? dockDrag.titleBarHandlers(panel.id) : {})}>
    <span className={`min-w-0 flex-1 truncate ${workspaceLook.titleText}`}>{panel.label}</span>
    {panel.headerControls && <span data-panel-titlebar-controls="" className="flex shrink-0 items-center gap-1">{panel.headerControls}</span>}
    {draggable && <button data-dock-remove={panel.id} type="button" aria-label={m.spectate_dock_remove({ panel: panel.label })}
      onClick={() => onUndock(panel.id)}
      className="flex h-8 w-8 shrink-0 items-center justify-center text-app-text-secondary hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent"><X size={14} aria-hidden="true" /></button>}
  </div>;
}

export function WorkspacePanelSection({ panel, className, inline = false, controls }: { panel: SpectateWorkspacePanel; className: string; inline?: boolean; controls: TitleBarControls }) {
  return <section id={panel.id} aria-label={panel.label} className={className}>
    {!panel.ownTitle && <PanelTitleBar key={`${panel.id}-titlebar`} panel={panel} inline={inline} controls={controls} />}
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">{panel.content}</div>
  </section>;
}
