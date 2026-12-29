import type { ReplayPanelLayout, ReplayPanelPage } from "@raceiq/shared/platform/runtime/display-settings";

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

export const MAX_DOCK_PAGES = 20;

export interface DockPagePreset {
  id: string;
  docked: readonly string[];
  /** Docked panels sharing a column, top to bottom. */
  stacks?: readonly (readonly string[])[];
}

/** The dock as it shipped before pages: the session's default panels. */
export const CLASSIC_PRESET = "classic";

function firstPage(layout: ReplayPanelLayout): ReplayPanelPage {
  const { pages: _pages, activePage: _activePage, knownPresets: _knownPresets, ...page } = layout;
  return page;
}

/** A premade page as saved: it names its preset and takes the preset's panels when shown. */
function presetPage(preset: DockPagePreset): ReplayPanelPage {
  return { widths: {}, railWidth: null, preset: preset.id };
}
/** A premade page keeps only how it is sized; its panels always come from the preset. */
function presetSizing(page: ReplayPanelPage): ReplayPanelPage {
  return { widths: page.widths, railWidth: page.railWidth, ...(page.heights ? { heights: page.heights } : {}), preset: page.preset };
}
/** Premade pages once could be rearranged in place; such a page is the user's own now, so it keeps its panels. */
function withoutLegacyEdit(page: ReplayPanelPage): ReplayPanelPage {
  if (!page.edited) return page;
  const { preset: _preset, edited: _edited, ...own } = page;
  return own;
}
/**
 * A layout saved before the Classic page existed has page 1 as the user's own page. Left as it shipped, that page is Classic;
 * rearranged, it stays the user's page, right after Classic. Read this way until the layout is next changed, so loading writes nothing.
 */
function predatesClassic(layout: ReplayPanelLayout): boolean {
  return !layout.preset && !layout.knownPresets?.includes(CLASSIC_PRESET);
}
function customizedFirstPage(layout: ReplayPanelLayout): boolean {
  return predatesClassic(layout) && !!(layout.docked || layout.order || layout.stacks);
}
/** Every saved page, page 1 first; a layout that never saved a page list has one page per remaining preset after page 1. */
function storedPages(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelPage[] {
  const first = withoutLegacyEdit(firstPage(layout));
  const rest = layout.pages?.map(withoutLegacyEdit) ?? presets.filter((preset) => preset.id !== first.preset && preset.id !== CLASSIC_PRESET).map(presetPage);
  if (!predatesClassic(layout)) return [first, ...rest];
  const classic = presetSizing({ ...first, preset: CLASSIC_PRESET });
  return customizedFirstPage(layout) ? [{ ...classic, widths: {} }, first, ...rest] : [classic, ...rest];
}
function fromPages(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], pages: readonly ReplayPanelPage[], activePage: number): ReplayPanelLayout {
  const [first, ...rest] = pages;
  return { ...first!, pages: rest, activePage, knownPresets: knownPresets(layout, presets) };
}
/**
 * A premade page is read-only and shows its preset's panels as they are now, not as they were when it was saved:
 * widgets appear as the session's channels load, and a preset that changes reaches layouts saved before it did.
 */
function withPresetPanels(page: ReplayPanelPage, presets: readonly DockPagePreset[]): ReplayPanelPage {
  if (!page.preset) return page;
  const preset = presets.find((item) => item.id === page.preset);
  if (!preset) return page;
  const { stacks: _stacks, ...rest } = page;
  return { ...rest, docked: [...preset.docked], order: [...preset.docked], ...(preset.stacks?.length ? { stacks: preset.stacks.map((stack) => [...stack]) } : {}) };
}

/** Page 1 is the top-level layout; absent `pages` means one page per preset after it. */
export function dockPages(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelPage[] {
  return storedPages(layout, presets).slice(0, MAX_DOCK_PAGES).map((page) => withPresetPanels(page, presets));
}

/** Page 1, user pages, and preset pages the current game offers; presets of other games stay saved but hidden. */
export function visiblePageIndexes(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): number[] {
  const offered = new Set(presets.map((preset) => preset.id));
  return dockPages(layout, presets).flatMap((page, index) => index === 0 || !page.preset || offered.has(page.preset) ? [index] : []);
}

export function activePageIndex(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): number {
  const index = customizedFirstPage(layout) ? (layout.activePage ?? 0) + 1 : layout.activePage;
  return index !== undefined && visiblePageIndexes(layout, presets).includes(index) ? index : 0;
}

export function pageLayout(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelPage {
  return dockPages(layout, presets)[activePageIndex(layout, presets)]!;
}

export function withActivePage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], page: ReplayPanelPage): ReplayPanelLayout {
  const index = activePageIndex(layout, presets);
  const saved = page.preset ? presetSizing(page) : page;
  if (index === 0 && !customizedFirstPage(layout)) {
    const next: ReplayPanelLayout = { ...saved };
    if (layout.pages) next.pages = layout.pages;
    if (layout.activePage !== undefined) next.activePage = layout.activePage;
    if (layout.knownPresets) next.knownPresets = layout.knownPresets;
    return next;
  }
  const pages = storedPages(layout, presets);
  pages[index] = saved;
  return fromPages(layout, presets, pages, index);
}

function withDefaultSizing({ docked, preset, edited, name }: ReplayPanelPage): ReplayPanelPage {
  return { widths: {}, railWidth: null, docked, preset, edited, name };
}
/** Drops every page's sizes, order and stacks; the pages, the panels on them and the open page stay. */
export function resetPanelLayout(layout: ReplayPanelLayout): ReplayPanelLayout {
  return { ...withDefaultSizing(layout), pages: layout.pages?.map(withDefaultSizing), activePage: layout.activePage, knownPresets: layout.knownPresets };
}

export function setActivePage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], index: number): ReplayPanelLayout {
  return customizedFirstPage(layout) ? fromPages(layout, presets, storedPages(layout, presets), index) : { ...layout, activePage: index };
}

export function addPage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], name: string): ReplayPanelLayout {
  const pages = storedPages(layout, presets);
  if (pages.length >= MAX_DOCK_PAGES) return layout;
  return fromPages(layout, presets, [...pages, { widths: {}, railWidth: null, docked: [], name }], pages.length);
}

/** First `candidate(n)` for n = start, start+1, … that is not in `taken` (compared trimmed, case-insensitive). */
export function uniquePageName(taken: readonly string[], candidate: (attempt: number) => string, start = 1): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  let attempt = start;
  while (used.has(candidate(attempt).trim().toLowerCase())) attempt++;
  return candidate(attempt);
}

/** Stores a trimmed name of at most 40 characters; built-in pages keep their own. */
export function renamePage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], index: number, name: string): ReplayPanelLayout {
  const pages = storedPages(layout, presets);
  const page = pages[index];
  const next = name.trim().slice(0, 40);
  if (!page || page.preset || !next) return layout;
  return fromPages(layout, presets, pages.with(index, { ...page, name: next }), activePageIndex(layout, presets));
}

/** Moves a stored page; the active page stays the same page. */
export function movePage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], from: number, to: number): ReplayPanelLayout {
  const pages = storedPages(layout, presets);
  if (from === to || from < 0 || to < 0 || from >= pages.length || to >= pages.length) return layout;
  const active = activePageIndex(layout, presets);
  const activePage = active === from ? to : from < active && to >= active ? active - 1 : from > active && to <= active ? active + 1 : active;
  const [moved] = pages.splice(from, 1);
  return fromPages(layout, presets, pages.toSpliced(to, 0, moved!), activePage);
}

/** Removes any page but the last one left. */
export function deletePage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], index: number): ReplayPanelLayout {
  const pages = storedPages(layout, presets);
  if (pages.length <= 1 || index < 0 || index >= pages.length) return layout;
  const active = activePageIndex(layout, presets);
  const activePage = active === index ? Math.max(0, index - 1) : active > index ? active - 1 : active;
  return fromPages(layout, presets, pages.toSpliced(index, 1), activePage);
}

/** Inserts a copy of page `index` after it as the user's own editable page, and opens the copy. */
function insertCopy(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], source: ReplayPanelPage, at: number, name: string): ReplayPanelLayout {
  const pages = storedPages(layout, presets);
  if (pages.length >= MAX_DOCK_PAGES) return layout;
  const { preset: _preset, edited: _edited, ...copy } = withPresetPanels(source, presets);
  return fromPages(layout, presets, pages.toSpliced(at, 0, { ...copy, docked: copy.docked ?? [], name }), at);
}

export function duplicatePage(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], index: number, name: string): ReplayPanelLayout {
  const source = dockPages(layout, presets)[index];
  return source ? insertCopy(layout, presets, source, index + 1, name) : layout;
}

/** Premade pages the current game offers that the user has deleted, in preset order. */
export function removedPresets<P extends DockPagePreset>(layout: ReplayPanelLayout, presets: readonly P[]): P[] {
  const present = new Set(storedPages(layout, presets).flatMap((page) => page.preset ? [page.preset] : []));
  return presets.filter((preset) => !present.has(preset.id));
}

/** Puts a deleted premade page back after the premade pages that precede it, and opens it. */
export function restorePreset(layout: ReplayPanelLayout, presets: readonly DockPagePreset[], id: string): ReplayPanelLayout {
  const pages = storedPages(layout, presets);
  const preset = presets.find((item) => item.id === id);
  if (!preset || pages.length >= MAX_DOCK_PAGES || pages.some((page) => page.preset === id)) return layout;
  const at = presetSlot(pages, presets, id);
  return fromPages(layout, presets, pages.toSpliced(at, 0, presetPage(preset)), at);
}

/** Puts every deleted premade page back in preset order until the limit; the active page stays the same page. */
export function restorePresets(layout: ReplayPanelLayout, presets: readonly DockPagePreset[]): ReplayPanelLayout {
  const pages = storedPages(layout, presets);
  let active = activePageIndex(layout, presets);
  const missing = removedPresets(layout, presets);
  let added = 0;
  for (const preset of missing) {
    if (pages.length >= MAX_DOCK_PAGES) break;
    const at = presetSlot(pages, presets, preset.id);
    pages.splice(at, 0, presetPage(preset));
    if (at <= active) active++;
    added++;
  }
  return added ? fromPages(layout, presets, pages, active) : layout;
}

function presetSlot(pages: readonly ReplayPanelPage[], presets: readonly DockPagePreset[], id: string): number {
  const earlier = new Set(presets.slice(0, presets.findIndex((preset) => preset.id === id)).map((preset) => preset.id));
  let at = 0;
  pages.forEach((page, index) => { if (page.preset && earlier.has(page.preset)) at = index + 1; });
  return at;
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
  const pages = storedPages(layout, presets);
  const known = new Set(layout.knownPresets ?? pages.flatMap((page) => page.preset ? [page.preset] : []));
  if (predatesClassic(layout)) known.add(CLASSIC_PRESET);
  const count = pages.length;
  let activePage = customizedFirstPage(layout) ? (layout.activePage ?? 0) + 1 : layout.activePage;
  presets.forEach((preset) => {
    if (known.has(preset.id) || pages.length >= MAX_DOCK_PAGES) return;
    const at = presetSlot(pages, presets, preset.id);
    pages.splice(at, 0, presetPage(preset));
    if (activePage !== undefined && activePage >= at) activePage += 1;
    known.add(preset.id);
  });
  if (pages.length === count) return layout;
  const [first, ...rest] = pages;
  return { ...first!, pages: rest, knownPresets: [...known], ...(activePage === undefined ? {} : { activePage }) };
}
