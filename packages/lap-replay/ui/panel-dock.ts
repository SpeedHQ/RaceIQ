import type { ReplayPanelLayout, ReplayPanelPage } from "../contracts/host";

export interface DockablePanel {
  id: string;
  /** Catalog-only panels stay out of the dock until the driver adds them. */
  defaultDocked?: boolean;
}

/** Panels currently in the dock; layouts saved before the dock was editable get the default set. */
export function dockedPanelIds(layout: ReplayPanelPage, panels: readonly DockablePanel[]): string[] {
  if (!layout.docked) return panels.filter((panel) => panel.defaultDocked !== false).map((panel) => panel.id);
  const available = new Set(panels.map((panel) => panel.id));
  return layout.docked.filter((id) => available.has(id));
}

/** Keeps panels the current session cannot show, so another session's dock is not pruned. */
function withDocked(layout: ReplayPanelPage, panels: readonly DockablePanel[], ids: readonly string[]): string[] {
  const available = new Set(panels.map((panel) => panel.id));
  return [...(layout.docked ?? []).filter((id) => !available.has(id)), ...ids];
}

export function addToDock<T extends ReplayPanelPage>(layout: T, panels: readonly DockablePanel[], id: string): T {
  const docked = dockedPanelIds(layout, panels);
  if (docked.includes(id)) return layout;
  return { ...layout, docked: withDocked(layout, panels, [...docked, id]), order: layout.order ? [...layout.order.filter((item) => item !== id), id] : layout.order };
}

export function removeFromDock<T extends ReplayPanelPage>(layout: T, panels: readonly DockablePanel[], id: string): T {
  const docked = dockedPanelIds(layout, panels);
  if (!docked.includes(id)) return layout;
  const stacks = layout.stacks?.map((stack) => stack.filter((item) => item !== id)).filter((stack) => stack.length > 1);
  return { ...layout, docked: withDocked(layout, panels, docked.filter((item) => item !== id)), stacks };
}

export const MAX_DOCK_PAGES = 8;

export interface DockPagePreset {
  id: string;
  docked: readonly string[];
  /** Docked panels sharing a column, top to bottom. */
  stacks?: readonly (readonly string[])[];
}

function firstPage(layout: ReplayPanelLayout): ReplayPanelPage {
  const { pages: _pages, activePage: _activePage, ...page } = layout;
  return page;
}

function extraPages(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelPage[] {
  return layout.pages ?? presets.map((preset) => ({
    widths: {}, railWidth: null, preset: preset.id, docked: [...preset.docked], order: [...preset.docked],
    ...(preset.stacks?.length ? { stacks: preset.stacks.map((stack) => [...stack]) } : {}),
  }));
}

/** Page 1 is the top-level layout; absent `pages` means one page per preset after it. */
export function dockPages(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelPage[] {
  return [firstPage(layout), ...extraPages(layout, presets).slice(0, MAX_DOCK_PAGES - 1)];
}

/** Page 1, user pages, and preset pages the current game offers; presets of other games stay saved but hidden. */
export function visiblePageIndexes(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): number[] {
  const offered = new Set(presets.map((preset) => preset.id));
  return dockPages(layout, presets).flatMap((page, index) => index === 0 || !page.preset || offered.has(page.preset) ? [index] : []);
}

export function activePageIndex(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): number {
  const index = layout.activePage;
  return index !== undefined && visiblePageIndexes(layout, presets).includes(index) ? index : 0;
}

export function pageLayout(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelPage {
  return dockPages(layout, presets)[activePageIndex(layout, presets)]!;
}

export function withActivePage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], page: ReplayPanelPage): ReplayPanelLayout {
  const index = activePageIndex(layout, presets);
  if (index === 0) {
    const next: ReplayPanelLayout = { ...page };
    if (layout.pages) next.pages = layout.pages;
    if (layout.activePage !== undefined) next.activePage = layout.activePage;
    return next;
  }
  const pages = [...extraPages(layout, presets)];
  pages[index - 1] = page;
  return { ...layout, pages };
}

export function setActivePage(layout: ReplayPanelLayout, index: number): ReplayPanelLayout {
  return { ...layout, activePage: index };
}

export function addPage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelLayout {
  const pages = dockPages(layout, presets);
  if (pages.length >= MAX_DOCK_PAGES) return layout;
  return { ...layout, pages: [...pages.slice(1), { widths: {}, railWidth: null, docked: [] }], activePage: pages.length };
}

export function deletePage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], index: number): ReplayPanelLayout {
  const pages = dockPages(layout, presets);
  if (index <= 0 || index >= pages.length) return layout;
  const active = activePageIndex(layout, presets);
  const activePage = active === index ? index - 1 : active > index ? active - 1 : active;
  return { ...layout, pages: pages.slice(1).filter((_, i) => i + 1 !== index), activePage };
}
