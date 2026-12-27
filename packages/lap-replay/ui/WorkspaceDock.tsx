import { Fragment, type ReactNode, type RefObject } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { DEFAULT_WIDTH, clampWidth, type SpectateWorkspacePanel, type WorkspacePagePreset } from "./workspace-layout";
import type { PanelColumn, SizedPanel, WorkspaceGeometry } from "./workspace-geometry";
import type { StackPosition } from "./workspace-moves";
import type { WorkspaceResize } from "./useWorkspaceResize";
import { WorkspacePanelSection, type TitleBarControls } from "./WorkspacePanelSection";

/** Height of a panel title bar (`h-9`), added to a panel's `minHeight` for its whole box. */
const TITLE_BAR_HEIGHT = 36;

function DockBrief({ preset, border }: { preset: WorkspacePagePreset | undefined; border: string }) {
  if (!preset?.question) return null;
  return <div data-dock-brief={preset.id} className={`shrink-0 border-app-border bg-app-bg px-3.5 py-2 ${border}`}>
    <p className="text-app-label font-semibold text-app-text">{preset.question}</p>
    {preset.lookFor && <p className="text-app-caption leading-4 text-app-text-muted">{preset.lookFor}</p>}
  </div>;
}

function EmptyPage({ geometry: { narrow, available, pinnedScale }, onEdit }: { geometry: WorkspaceGeometry; onEdit: () => void }) {
  return <div data-dock-empty="" className={`flex flex-col gap-2 border-app-border bg-app-bg p-4 ${narrow ? "border-t" : "shrink-0 border-l"}`} style={narrow ? undefined : { width: Math.round(clampWidth(DEFAULT_WIDTH, available) * pinnedScale) }}>
    <p className="text-app-label font-semibold text-app-text">{m.spectate_dock_page_empty_title()}</p>
    <p className="text-app-detail text-app-text-muted">{m.spectate_dock_page_empty_hint()}</p>
    {narrow
      ? <p className="text-app-detail text-app-text-secondary">{m.spectate_dock_edit_narrow()}</p>
      : <Button data-dock-empty-action="" variant="app-outline" onClick={onEdit} className="self-start">{m.spectate_dock_page_empty_action()}</Button>}
  </div>;
}

export interface WorkspaceDockProps {
  geometry: WorkspaceGeometry;
  activePreset: WorkspacePagePreset | undefined;
  scoped: boolean;
  /** Section header or lap key shown once above the page's panels. */
  keySlot: ReactNode;
  emptyPage: boolean;
  onEdit: () => void;
  controls: TitleBarControls;
}

export function PhoneDock({ dockRef, pinned, geometry, activePreset, scoped, keySlot, emptyPage, onEdit, controls }: WorkspaceDockProps & {
  dockRef: RefObject<HTMLDivElement | null>;
  pinned: readonly SpectateWorkspacePanel[];
}) {
  return <div ref={dockRef} data-panel-rail="" data-dock-scoped={scoped ? "" : undefined} className="flex min-h-svh shrink-0 flex-col" aria-label={m.spectate_telemetry()}>
    <DockBrief preset={activePreset} border="border-t" />
    {emptyPage && <EmptyPage geometry={geometry} onEdit={onEdit} />}
    {keySlot && <div className="sticky top-0 z-20 border-y border-app-border bg-app-bg">{keySlot}</div>}
    {[...geometry.panelTabs, ...pinned].map((panel) => <div key={panel.id} className="flex flex-col border-t border-app-border" style={{ height: panel.minHeight ? panel.minHeight + TITLE_BAR_HEIGHT : undefined }}>
      <WorkspacePanelSection panel={panel} controls={controls} className={`relative flex flex-col overflow-hidden border-l border-app-border bg-app-bg ${panel.minHeight ? "min-h-0 flex-1" : "h-[min(28rem,80svh)]"}`} />
    </div>)}
  </div>;
}

/** Panels share the column's height down to their minimums; below that the column scrolls as one. */
function rowMinHeight(panel: SizedPanel, column: PanelColumn) {
  if (panel.minHeight) return panel.minHeight + TITLE_BAR_HEIGHT;
  return column.panels.some((other) => other.minHeight) ? 256 : 0;
}

function StackSeparator({ upper, lower, resize: { weightOf, stackHandlers } }: { upper: SizedPanel; lower: SizedPanel; resize: WorkspaceResize }) {
  return <div role="separator" tabIndex={0} aria-orientation="horizontal" aria-label={m.spectate_resize_between({ left: upper.label, right: lower.label })}
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(100 * weightOf(upper.id) / (weightOf(upper.id) + weightOf(lower.id)))}
    className="absolute inset-x-0 -top-1.5 z-40 h-3 cursor-row-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-x-0 after:top-1/2 after:h-0.5 after:-translate-y-1/2 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
    {...stackHandlers(upper.id, lower.id)} />;
}
function DropIndicator({ drop }: { drop: StackPosition }) {
  return <div aria-hidden="true" data-panel-drop-indicator={drop}
    className={`pointer-events-none absolute inset-x-0 z-50 h-1/2 bg-app-accent/15 ${drop === "above" ? "top-0 border-t-2" : "bottom-0 border-b-2"} border-app-accent`} />;
}
function StackedPanel({ panel, row, column, resize, controls }: { panel: SizedPanel; row: number; column: PanelColumn; resize: WorkspaceResize; controls: TitleBarControls }) {
  const { tabDrop } = controls.dockDrag;
  const upper = column.panels[row - 1];
  const drop = tabDrop?.target === panel.id ? tabDrop.position : undefined;
  return <div data-panel-drop={panel.id} className="relative flex flex-col" style={{ flex: column.panels.length > 1 ? `${resize.weightOf(panel.id)} 1 0px` : "1 1 0px", minHeight: rowMinHeight(panel, column) }}>
    {upper && <StackSeparator upper={upper} lower={panel} resize={resize} />}
    <WorkspacePanelSection panel={panel} inline={row > 0} controls={controls} className="relative flex min-h-0 flex-1 flex-col overflow-hidden border-l border-app-border bg-app-bg" />
    {drop && <DropIndicator drop={drop} />}
  </div>;
}

/** Outside the column so it stays put while a column of fixed-size panels scrolls. */
function ColumnSeparator({ left, column, available, resize }: { left: PanelColumn; column: PanelColumn; available: number; resize: WorkspaceResize }) {
  return <div className="relative z-40 w-0 shrink-0 self-stretch">
    <div role="separator" data-column-resize={column.id} tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_between({ left: left.panels[0]!.label, right: column.panels[0]!.label })}
      aria-valuemin={clampWidth(0, available)}
      aria-valuemax={clampWidth(available, available)}
      aria-valuenow={left.width}
      className="absolute inset-y-0 left-0 w-3 cursor-col-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
      {...resize.columnHandlers(left.id)} />
  </div>;
}
/** Pinned to the visible right edge while columns overflow, so the last column stays resizable. */
function LastColumnSeparator({ column, available, resize }: { column: PanelColumn; available: number; resize: WorkspaceResize }) {
  return <div className="sticky right-0 z-40 w-0 shrink-0 self-stretch">
    <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_column({ panel: column.panels[0]!.label })}
      aria-valuemin={clampWidth(0, available)}
      aria-valuemax={clampWidth(available, available)}
      aria-valuenow={column.width}
      data-panel-end-resize=""
      className="absolute inset-y-0 right-0 w-2 cursor-col-resize touch-none outline-none before:absolute before:inset-y-0 before:right-0 before:w-px before:bg-app-border hover:before:w-0.5 hover:before:bg-app-accent after:pointer-events-none after:absolute after:inset-y-0 after:right-0 after:w-0.5 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
      {...resize.columnHandlers(column.id)} />
  </div>;
}

function RailColumns({ geometry: { columns, available, pinnedScale }, resize, controls }: { geometry: WorkspaceGeometry; resize: WorkspaceResize; controls: TitleBarControls }) {
  return <aside className="flex min-h-0 min-w-0 flex-1 overflow-y-hidden overflow-x-auto border-l border-app-border bg-app-bg" aria-label={m.spectate_telemetry()}>
    {columns.map((column, index) => <Fragment key={column.id}>
      {index > 0 && <ColumnSeparator left={columns[index - 1]!} column={column} available={available} resize={resize} />}
      <div data-panel-column={column.id}
        className={`relative flex h-full shrink-0 flex-col overflow-y-auto ${index > 0 ? "shadow-[inset_1px_0_0_var(--app-border)]" : ""}`} style={{ width: Math.round(column.width * pinnedScale) }}>
        {column.panels.map((panel, row) => <StackedPanel key={panel.id} panel={panel} row={row} column={column} resize={resize} controls={controls} />)}
      </div>
    </Fragment>)}
    {columns.length > 1 && <LastColumnSeparator column={columns.at(-1)!} available={available} resize={resize} />}
  </aside>;
}

function PinnedColumn({ panel, available, resize, controls }: { panel: SizedPanel; available: number; resize: WorkspaceResize; controls: TitleBarControls }) {
  return <aside data-panel-pinned={panel.id} aria-label={panel.label} className="relative z-30 flex h-full min-h-0 shrink-0 flex-col bg-app-bg" style={{ width: panel.width }}>
    <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_column({ panel: panel.label })}
      aria-valuemin={clampWidth(0, available)} aria-valuemax={clampWidth(available, available)} aria-valuenow={panel.width}
      className="absolute inset-y-0 left-0 z-40 w-3 cursor-col-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
      {...resize.pinnedHandlers(panel.id, panel.width)} />
    <WorkspacePanelSection panel={panel} controls={controls} className="relative flex min-h-0 flex-1 flex-col overflow-hidden border-l border-app-border bg-app-bg" />
  </aside>;
}

export function DesktopDock({ geometry, activePreset, scoped, keySlot, emptyPage, onEdit, controls, resize }: WorkspaceDockProps & { resize: WorkspaceResize }) {
  const { columns, pinnedColumns, available, railMinimum, railMaximum, railWidth, shownRailWidth } = geometry;
  return <>
    <div data-panel-rail="" data-dock-scoped={scoped ? "" : undefined} className="relative z-30 flex min-h-0 shrink-0 flex-col" style={{ width: shownRailWidth }}>
      {columns.length > 0 && <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label={m.spectate_resize_panel()}
        aria-valuemin={railMinimum} aria-valuemax={railMaximum} aria-valuenow={railWidth}
        className="absolute inset-y-0 -left-1.5 z-50 w-3 cursor-col-resize touch-none outline-none after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:w-0.5 after:-translate-x-1/2 after:bg-app-accent after:opacity-0 focus-visible:after:opacity-100"
        {...resize.columnHandlers()} />}
      <DockBrief preset={activePreset} border="border-b border-l" />
      {keySlot && <div className="shrink-0 border-b border-l border-app-border bg-app-bg">{keySlot}</div>}
      <RailColumns geometry={geometry} resize={resize} controls={controls} />
    </div>
    {emptyPage && <EmptyPage geometry={geometry} onEdit={onEdit} />}
    {pinnedColumns.map((panel) => <PinnedColumn key={panel.id} panel={panel} available={available} resize={resize} controls={controls} />)}
  </>;
}
