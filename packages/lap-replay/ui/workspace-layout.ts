import type { ReactNode } from "react";
import type { ReplayPanelLayout, ReplayPanelPage } from "@raceiq/shared/platform/runtime/display-settings";
import type { DockCategory } from "./dock-widgets/catalog";
import { CLASSIC_PRESET, MAX_DOCK_PAGES, type DockPagePreset } from "./panel-dock";

export const DEFAULT_WIDTH = 310;
export const MIN_WIDTH = 270;
export const MIN_SCENE_WIDTH = 320;

export interface SpectateWorkspacePanel {
  id: string;
  label: string;
  open: boolean;
  /** Catalog group; base panels without one are listed under panels. */
  category?: DockCategory;
  width?: number;
  toggle: (open: boolean) => void;
  content: ReactNode;
  headerControls?: ReactNode;
  collapseOnNarrow?: boolean;
  defaultDocked?: boolean;
  /** Shown on every dock page, never offered by the catalog, and not removable. */
  pinned?: boolean;
  /** The host page has its own button for this pinned panel. */
  hostToggle?: boolean;
  ownTitle?: boolean;
  /** Share of its column's height against the panels stacked with it; 1 when absent. The user's own resize overrides it. */
  grow?: number;
  /** Least height the panel body needs, in px. A column shorter than its panels' minimums scrolls as one. */
  minHeight?: number;
  /** Describes the section under the cursor, so a page showing it carries the dock's section header. */
  scoped?: boolean;
}
export interface WorkspacePagePreset extends DockPagePreset {
  label: string;
  /** The driving problem a premade page answers, and what on it shows the answer. */
  question?: string;
  lookFor?: string;
  /** Narrows the page's columns to the rail while each keeps its least width, instead of scrolling sideways. */
  fitsRail?: boolean;
}

export const EMPTY_LAYOUT: ReplayPanelLayout = { widths: {}, railWidth: null, preset: CLASSIC_PRESET };
/** Two laps open on Where time goes, the page after Overview, until the driver picks another. */
export const COMPARE_LAYOUT: ReplayPanelLayout = { ...EMPTY_LAYOUT, activePage: 1 };

export function clampWidth(value: number, available: number) {
  const maximum = Math.max(0, available - Math.min(MIN_SCENE_WIDTH, available * 0.5));
  const minimum = Math.min(MIN_WIDTH, maximum);
  return Math.round(Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : DEFAULT_WIDTH)));
}

function positiveNumbers(value: unknown): Record<string, number> {
  return value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).filter(([, item]) => typeof item === "number" && Number.isFinite(item) && item > 0))
    : {};
}
function parseStacks(value: unknown): string[][] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const stacks: string[][] = [];
  for (const entry of value) {
    if (!Array.isArray(entry)) continue;
    const stack = entry.filter((id): id is string => typeof id === "string" && !seen.has(id));
    for (const id of stack) seen.add(id);
    if (stack.length > 1) stacks.push(stack);
  }
  return stacks;
}
function stringList(value: unknown) {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : undefined;
}
function parsePage(saved: Partial<Record<keyof ReplayPanelLayout, unknown>>, panels: readonly SpectateWorkspacePanel[]): ReplayPanelPage {
  return {
    widths: positiveNumbers(saved.widths),
    railWidth: typeof saved.railWidth === "number" && Number.isFinite(saved.railWidth) && saved.railWidth > 0 ? saved.railWidth : null,
    railPanels: stringList(saved.railPanels) ?? panels.filter((panel) => panel.open && !panel.pinned).map((panel) => panel.id),
    order: stringList(saved.order), stacks: parseStacks(saved.stacks), heights: positiveNumbers(saved.heights), docked: stringList(saved.docked),
    preset: typeof saved.preset === "string" ? saved.preset : undefined, edited: saved.edited === true ? true : undefined,
    name: typeof saved.name === "string" && saved.name ? saved.name : undefined,
  };
}
/** Accepts the current layout shape and the legacy single telemetry width. */
export function parseLayout(stored: unknown, panels: readonly SpectateWorkspacePanel[]): ReplayPanelLayout | null {
  if (typeof stored === "number" && Number.isFinite(stored) && stored > 0) {
    const telemetry = panels.find((panel) => panel.collapseOnNarrow);
    return { widths: telemetry ? { [telemetry.id]: stored } : {}, railWidth: null };
  }
  if (!stored || typeof stored !== "object") return null;
  const saved = stored as Partial<Record<keyof ReplayPanelLayout, unknown>>;
  const pages = Array.isArray(saved.pages)
    ? saved.pages.filter((page): page is Record<string, unknown> => !!page && typeof page === "object").slice(0, MAX_DOCK_PAGES - 1).map((page) => parsePage(page, panels))
    : undefined;
  return {
    ...parsePage(saved, panels), pages, knownPresets: stringList(saved.knownPresets),
    activePage: typeof saved.activePage === "number" && Number.isInteger(saved.activePage) && saved.activePage >= 0 ? saved.activePage : undefined,
  };
}
export function readLocalLayout(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; }
}
export function removeLocalLayout(key: string) {
  try { localStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
}
export function writeLocalLayout(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* Storage may be unavailable. */ }
}
