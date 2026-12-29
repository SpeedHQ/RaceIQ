import type { RefObject } from "react";
import { ChevronDown, MoreHorizontal, PanelRightClose, PanelRightOpen, Sparkles } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import type { DockAction } from "./dock-actions";
import type { SpectateWorkspacePanel } from "./workspace-layout";
import type { PageTab, WorkspacePages } from "./workspace-pages";
import type { PageDrag, PageRename } from "./useDockPages";

function PageNameField({ rename }: { rename: PageRename }) {
  return <input data-dock-page-name="" type="text" aria-label={m.spectate_dock_page_name()} value={rename.draft} maxLength={40} autoFocus
    onFocus={(event) => event.currentTarget.select()}
    onChange={(event) => rename.setDraft(event.target.value)}
    onKeyDown={(event) => {
      if (event.key === "Enter") { event.preventDefault(); rename.commit(); }
      else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); rename.close(); }
    }}
    onBlur={(event) => {
      // Closing the actions menu hands focus back to its trigger right after the field opens; that is not the user leaving.
      if (performance.now() - rename.openedAt.current < 300) { event.currentTarget.focus(); return; }
      rename.commit();
    }}
    className="w-40 min-w-0 shrink-0 rounded-md bg-app-surface-hover px-3 text-app-label font-medium text-app-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent" />;
}

function dropSideOf(drop: PageDrag["drop"], index: number) {
  if (!drop || drop.to !== index || drop.from === index) return null;
  return drop.to > drop.from ? "right-0" : "left-0";
}
function pageTabTone(active: boolean, editing: boolean) {
  if (active) return "bg-app-surface-hover font-medium text-app-text";
  return editing ? "cursor-not-allowed text-app-text-muted" : "text-app-text-secondary hover:text-app-text";
}

interface PageStripProps {
  pages: WorkspacePages;
  editing: boolean;
  rename: PageRename;
  pageDrag: PageDrag;
  goToPage: (index: number) => void;
}
function PageTabButton({ tab: { index, question, shortcut, label, locked }, pages, editing, rename, pageDrag, goToPage }: PageStripProps & { tab: PageTab }) {
  const active = index === pages.activeIndex;
  const dropSide = dropSideOf(pageDrag.drop, index);
  const props = {
    "data-dock-page": index,
    type: "button" as const,
    "aria-pressed": active,
    "aria-keyshortcuts": shortcut,
    onClick: () => {
      if (pageDrag.suppressClick.current) { pageDrag.suppressClick.current = false; return; }
      goToPage(index);
    },
    onDoubleClick: () => { if (!locked) rename.start(index); },
    ...pageDrag.handlers(index),
    className: `relative flex shrink-0 items-center rounded-md px-3 text-app-label focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent ${pageDrag.drop?.from === index ? "opacity-60" : ""} ${pageTabTone(active, editing)}`,
  };
  const content = <>{label}{dropSide && <span aria-hidden="true" data-dock-page-drop="" className={`pointer-events-none absolute inset-y-0 w-0.5 bg-app-accent ${dropSide}`} />}</>;
  return question || shortcut
    ? <Tooltip><TooltipTrigger render={<button {...props} />}>{content}</TooltipTrigger><TooltipContent side="bottom">{question}{shortcut && <kbd className="font-sans tabular-nums text-app-text-muted">{shortcut}</kbd>}</TooltipContent></Tooltip>
    : <button {...props}>{content}</button>;
}

function ClippedPagesMenu({ tabs, goToPage }: { tabs: readonly PageTab[]; goToPage: (index: number) => void }) {
  return <DropdownMenu align="right"
    trigger={<button data-dock-pages-more="" type="button" aria-label={m.spectate_dock_pages_more()} className="flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-app-label text-app-text-secondary hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">
      <MoreHorizontal size={14} aria-hidden="true" />{tabs.length}
    </button>}
    items={tabs.map((tab) => ({ key: `page-${tab.index}`, label: tab.label, onClick: () => goToPage(tab.index) }))} />;
}
function DockActionsMenu({ actions }: { actions: DockAction[] }) {
  return <DropdownMenu align="right"
    trigger={<button data-dock-actions="" type="button" className="flex h-8 shrink-0 items-center gap-1 rounded-md px-3 text-app-label text-app-text-secondary hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">
      {m.label_actions()}<ChevronDown size={14} aria-hidden="true" />
    </button>}
    items={actions} />;
}
function DockToggle({ hidden, setHidden }: { hidden: boolean; setHidden: (hidden: boolean) => void }) {
  const label = hidden ? m.spectate_dock_show() : m.spectate_dock_hide();
  return <button data-dock-toggle="" type="button" aria-pressed={!hidden} aria-label={label} title={label}
    onClick={() => setHidden(!hidden)}
    className="flex size-8 shrink-0 items-center justify-center rounded-md text-app-text-secondary hover:bg-app-surface-hover hover:text-app-text focus-visible:outline-2 focus-visible:outline-app-accent">
    {hidden ? <PanelRightOpen size={16} aria-hidden="true" /> : <PanelRightClose size={16} aria-hidden="true" />}
  </button>;
}
function PinnedPanelToggle({ panel }: { panel: SpectateWorkspacePanel }) {
  return <Button data-panel-toggle={panel.id} variant="app-outline" aria-pressed={panel.open} aria-expanded={panel.open} aria-controls={panel.open ? panel.id : undefined}
    onClick={() => panel.toggle(!panel.open)}
    className={`m-0.5 ml-1 flex h-8 shrink-0 items-center justify-center gap-1 border-app-accent px-3 text-app-label font-semibold ${panel.open ? "bg-app-accent text-app-on-filled hover:bg-app-accent" : "bg-transparent text-app-accent hover:bg-app-accent/10"}`}>
    <Sparkles size={14} aria-hidden="true" /><span className="truncate">{panel.label}</span>
  </Button>;
}

/** The page strip, the page actions, and the dock and pinned-panel toggles. */
export function WorkspaceHeader({ strip, clippedPages, panels, narrow, editActive, dockHidden, setDockHidden, menuActions, ...stripProps }: PageStripProps & {
  strip: RefObject<HTMLDivElement | null>;
  clippedPages: readonly number[];
  panels: readonly SpectateWorkspacePanel[];
  narrow: boolean;
  editActive: boolean;
  dockHidden: boolean;
  setDockHidden: (hidden: boolean) => void;
  /** Null when the host lists the actions in its own menu. */
  menuActions: DockAction[] | null;
}) {
  const { pages, editing, rename, goToPage } = stripProps;
  const hiddenTabs = pages.tabs.filter((tab) => clippedPages.includes(tab.index));
  return <div className="flex h-10 min-w-0 items-center justify-end gap-1 px-1">
    <div ref={strip} role="group" aria-label={m.spectate_dock_pages()} data-dock-pages="" className="flex h-8 min-w-0 gap-0.5 overflow-x-auto whitespace-nowrap rounded-lg bg-app-surface-alt p-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {pages.tabs.map((tab) => rename.renaming === tab.index ? <PageNameField key={tab.index} rename={rename} /> : <PageTabButton key={tab.index} tab={tab} {...stripProps} />)}
    </div>
    {!editing && hiddenTabs.length > 0 && <ClippedPagesMenu tabs={hiddenTabs} goToPage={goToPage} />}
    {!editing && menuActions && <DockActionsMenu actions={menuActions} />}
    {!narrow && !editActive && <DockToggle hidden={dockHidden} setHidden={setDockHidden} />}
    {!editActive && panels.filter((panel) => panel.pinned).map((panel) => <PinnedPanelToggle key={panel.id} panel={panel} />)}
  </div>;
}
