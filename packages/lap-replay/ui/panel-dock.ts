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

export const MAX_DOCK_PAGES = 10;

export interface DockPagePreset {
  id: string;
  docked: readonly string[];
  /** Docked panels sharing a column, top to bottom. */
  stacks?: readonly (readonly string[])[];
}

function firstPage(layout: ReplayPanelLayout): ReplayPanelPage {
  const { pages: _pages, activePage: _activePage, knownPresets: _knownPresets, ...page } = layout;
  return page;
}

/** A premade page as saved: it names its preset and takes the preset's panels when shown. */
function presetPage(preset: DockPagePreset): ReplayPanelPage {
  return { widths: {}, railWidth: null, preset: preset.id };
}
function extraPages(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelPage[] {
  return layout.pages ?? presets.map(presetPage);
}
/**
 * A premade page the user has not rearranged shows its preset's panels as they are now, not as they were when it was saved:
 * widgets appear as the session's channels load, and a preset that changes reaches layouts saved before it did.
 */
function withPresetPanels(page: ReplayPanelPage, presets: readonly DockPagePreset[]): ReplayPanelPage {
  if (!page.preset || page.edited) return page;
  const preset = presets.find((item) => item.id === page.preset);
  if (!preset) return page;
  const { stacks: _stacks, ...rest } = page;
  return { ...rest, docked: [...preset.docked], order: [...preset.docked], ...(preset.stacks?.length ? { stacks: preset.stacks.map((stack) => [...stack]) } : {}) };
}

/** Page 1 is the top-level layout; absent `pages` means one page per preset after it. */
export function dockPages(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelPage[] {
  return [firstPage(layout), ...extraPages(layout, presets).slice(0, MAX_DOCK_PAGES - 1).map((page) => withPresetPanels(page, presets))];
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
    if (layout.knownPresets) next.knownPresets = layout.knownPresets;
    return next;
  }
  const pages = [...extraPages(layout, presets)];
  pages[index - 1] = page.preset ? { ...page, edited: true } : page;
  return { ...layout, pages, knownPresets: knownPresets(layout, presets) };
}

export function setActivePage(layout: ReplayPanelLayout, index: number): ReplayPanelLayout {
  return { ...layout, activePage: index };
}

export function addPage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelLayout {
  const pages = extraPages(layout, presets);
  if (pages.length >= MAX_DOCK_PAGES - 1) return layout;
  return { ...layout, pages: [...pages, { widths: {}, railWidth: null, docked: [] }], activePage: pages.length + 1, knownPresets: knownPresets(layout, presets) };
}

export function deletePage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], index: number): ReplayPanelLayout {
  const pages = extraPages(layout, presets);
  if (index <= 0 || index > pages.length) return layout;
  const active = activePageIndex(layout, presets);
  const activePage = active === index ? index - 1 : active > index ? active - 1 : active;
  return { ...layout, pages: pages.filter((_, i) => i + 1 !== index), activePage, knownPresets: knownPresets(layout, presets) };
}

function knownPresets(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): string[] {
  return [...new Set([...(layout.knownPresets ?? []), ...presets.map((preset) => preset.id)])];
}

/**
 * A saved page list predates premade pages added since. Each one the layout has never been offered is inserted once,
 * after the premade pages that precede it; one the user later deletes stays deleted.
 */
export function adoptNewPresets(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelLayout {
  if (!layout.pages) return layout;
  const known = new Set(layout.knownPresets ?? layout.pages.flatMap((page) => page.preset ? [page.preset] : []));
  const pages = [...layout.pages];
  let activePage = layout.activePage;
  presets.forEach((preset, order) => {
    if (known.has(preset.id) || pages.length >= MAX_DOCK_PAGES - 1) return;
    const earlier = new Set(presets.slice(0, order).map((item) => item.id));
    let at = 0;
    pages.forEach((page, index) => { if (page.preset && earlier.has(page.preset)) at = index + 1; });
    pages.splice(at, 0, presetPage(preset));
    if (activePage !== undefined && activePage > at) activePage += 1;
    known.add(preset.id);
  });
  if (pages.length === layout.pages.length) return layout;
  return { ...layout, pages, knownPresets: [...known], ...(activePage === undefined ? {} : { activePage }) };
}
