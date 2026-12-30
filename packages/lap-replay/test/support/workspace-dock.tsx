import { act, answerRequests, fireEvent, renderWithQueries, screen, testQueryClient, within } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
import { spyOn } from "bun:test";
import { useState, type ReactElement } from "react";
import type { DockWidgetsInput } from "../../ui/dock-widgets/useDockWidgets";
import { SpectateWorkspace, type WorkspacePagePreset } from "../../ui/SpectateWorkspace";
import type { SpectateWorkspacePanel } from "../../ui/workspace-layout";

export const TELEMETRY = "spectate-telemetry-panel", CAR = "spectate-2d-panel", DATA = "spectate-data-panel", INSIGHTS = "spectate-insights-panel", AI = "spectate-ai-panel";
export const KNOWN_PRESETS = ["classic", "basics", "current", "corners", "car", "braking", "traction", "hybrid"];
export const EMPTY = { widths: {}, railWidth: null } as const;
const COMPARE_KEY = "spectate-panel-width", REPLAY_KEY = "replay-panel-width";

/** One page of the user's own holding exactly these panels. */
export function ownPage(docked: readonly string[], extra: Partial<ReplayPanelLayout> = {}): ReplayPanelLayout {
  return { widths: {}, railWidth: null, docked: [...docked], order: [...docked], knownPresets: KNOWN_PRESETS, pages: [], activePage: 0, ...extra };
}

interface SettingsServer {
  /** Every saved layout in order. */
  saves: ReplayPanelLayout[];
  saved: (key?: string) => ReplayPanelLayout | undefined;
  layouts: Record<string, ReplayPanelLayout>;
}

/** The settings the app server keeps, starting from `layout`. */
export function settingsServer(layout?: ReplayPanelLayout, key = COMPARE_KEY): SettingsServer {
  const layouts: Record<string, ReplayPanelLayout> = layout ? { [key]: layout } : {};
  const saves: ReplayPanelLayout[] = [];
  const save = (target: string) => ({ body }: { body: unknown }) => {
    const next = body as ReplayPanelLayout;
    layouts[target] = next;
    saves.push(next);
    return { ok: true };
  };
  answerRequests({ [`PUT /api/settings/panel-layouts/${COMPARE_KEY}`]: save(COMPARE_KEY), [`PUT /api/settings/panel-layouts/${REPLAY_KEY}`]: save(REPLAY_KEY) });
  return { saves, layouts, saved: (target = key) => layouts[target] };
}

export function setViewport(width: number, height = 1000) {
  act(() => (window as unknown as { happyDOM: { setViewport: (size: { width: number; height: number }) => void } }).happyDOM.setViewport({ width, height }));
}

/** Mounts a scene that never starts its renderer: it waits for the first frame, and a test has no worker or canvas to draw with. */
export function withoutRenderer<T>(mount: () => T): T {
  const frame = spyOn(globalThis, "requestAnimationFrame").mockReturnValue(0);
  try {
    return mount();
  } finally {
    frame.mockRestore();
  }
}

const flush = () => act(async () => {
  const { promise, resolve } = Promise.withResolvers<void>();
  setImmediate(resolve);
  await promise;
});

/** The dock with plain panels in place of the replay's own. */
export function PlainWorkspace({ dock, pagePresets, onPageSelected }: WorkspaceOptions) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const panel = (id: string, label: string, extra: Partial<SpectateWorkspacePanel> = {}): SpectateWorkspacePanel => ({
    id, label, open: open[id] ?? false, toggle: (next) => setOpen((current) => ({ ...current, [id]: next })), content: <p>{label} content</p>, ...extra,
  });
  return <SpectateWorkspace storageKey={COMPARE_KEY} dock={dock} pagePresets={pagePresets} onPageSelected={onPageSelected} panels={[
    panel(TELEMETRY, "Telemetry", { collapseOnNarrow: true }), panel(CAR, "Car layout", { width: 384 }), panel(DATA, "Data", { width: 384 }), panel(INSIGHTS, "Insights", { width: 384 }),
    panel(AI, "AI Analysis", { pinned: true }),
  ]}><p>Scene</p></SpectateWorkspace>;
}

interface WorkspaceOptions {
  dock?: DockWidgetsInput;
  pagePresets?: readonly WorkspacePagePreset[];
  onPageSelected?: (presetId: string | undefined) => void;
}

const ids = (root: ParentNode, selector: string, attribute: string) => Array.from(root.querySelectorAll(selector), (element) => element.getAttribute(attribute)!);

/** Opens the workspace the way a page load does: settings from the server, this browser's storage kept. */
export async function openWorkspace(server: SettingsServer, { width = 1600, content = <PlainWorkspace /> }: { width?: number; content?: ReactElement } = {}) {
  setViewport(width);
  const client = testQueryClient();
  client.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, panelLayouts: { ...server.layouts } });
  const view = withoutRenderer(() => renderWithQueries(content, client));
  const { user, container } = view;
  const tabs = () => within(screen.getByRole("group", { name: "Dock pages" })).getAllByRole("button");
  const tab = (name: string) => tabs().find((item) => item.textContent === name)!;
  const section = (id: string) => document.getElementById(id);
  const menu = async () => {
    await user.click(screen.getByRole("button", { name: "Actions" }));
    return screen.findAllByRole("menuitem");
  };
  const action = async (name: string) => (await menu()).find((item) => item.textContent!.startsWith(name));
  await flush();
  return {
    ...view, tabs, tab, section, action, flush,
    pageNames: () => tabs().map((item) => item.textContent),
    activePage: () => tabs().find((item) => item.getAttribute("aria-pressed") === "true")?.textContent,
    /** Panel ids by column, top to bottom. */
    columns: () => Array.from(container.querySelectorAll("[data-panel-column]"), (column) => ids(column, "section[id]", "id")),
    /** Title bars in page order, the pinned panel last. */
    titleBars: () => ids(container, "[data-panel-titlebar]", "data-panel-titlebar"),
    toggles: () => ids(container, "[data-panel-toggle]", "data-panel-toggle"),
    catalog: () => screen.queryByRole("region", { name: "Add widgets" }),
    cards: () => ids(container, "[data-dock-card]", "data-dock-card"),
    prompt: () => screen.queryByRole("alertdialog"),
    openPage: async (name: string) => { await user.click(tab(name)); await flush(); },
    run: async (name: string) => { await user.click((await action(name))!); await flush(); },
    /** What the menu says about an action: whether it can run, and why not. */
    explain: async (name: string) => {
      const item = await action(name);
      const result = item && { enabled: item.getAttribute("aria-disabled") !== "true", text: item.textContent };
      await user.keyboard("{Escape}");
      await flush();
      return result;
    },
    press: async (name: string | RegExp) => { await user.click(screen.getByRole("button", { name })); await flush(); },
    reload: async (next: { width?: number; freshBrowser?: boolean } = {}) => {
      view.unmount();
      if (next.freshBrowser) localStorage.clear();
      return openWorkspace(server, { width: next.width ?? width, content });
    },
  };
}
/** Places `target` under the pointer; `at` is the height inside its panel, 0 for the top and 1 for the bottom. */
function pointAt(target: Element, at: number) {
  const row = target.closest<HTMLElement>("[data-panel-drop]");
  if (row) row.getBoundingClientRect = () => box(0, 400, 100);
  document.elementFromPoint = () => target;
  document.elementsFromPoint = () => [target];
  return { clientX: 200, clientY: 100 * at };
}

export const POINTER = { pointerId: 1, isPrimary: true, button: 0 };

const box = (left: number, width: number, height = 30) => ({ x: left, y: 0, left, top: 0, right: left + width, bottom: height, width, height, toJSON: () => ({}) });
/** Lays the page tabs out 100 px apart in a strip 200 px wide. */
export function placeTabs(tabs: readonly HTMLElement[]) {
  tabs[0]!.parentElement!.getBoundingClientRect = () => box(0, 200);
  tabs.forEach((tab, index) => { tab.getBoundingClientRect = () => box(index * 100, 100); });
}
/** Holds back everything that draws only when visible until the returned function scrolls it into view. */
export function showsPreviews() {
  const shown: (() => void)[] = [];
  class Observer implements IntersectionObserver {
    root = null; rootMargin = ""; scrollMargin = ""; thresholds = [];
    constructor(private readonly callback: IntersectionObserverCallback) {}
    observe(target: Element) { shown.push(() => this.callback([{ isIntersecting: true, target } as unknown as IntersectionObserverEntry], this)); }
    unobserve() {}
    disconnect() {}
    takeRecords() { return []; }
  }
  spyOn(globalThis, "IntersectionObserver").mockImplementation(((callback: IntersectionObserverCallback) => new Observer(callback)) as never);
  return () => act(() => { for (const show of shown.splice(0)) show(); });
}

/** Drags from one element to a spot over another with the primary pointer. */
export async function drag(from: Element, to: Element, { at = 0.5, cancel }: { at?: number; cancel?: () => Promise<void> } = {}) {
  const spot = pointAt(to, at);
  fireEvent.pointerDown(from, { ...POINTER, clientX: -400, clientY: -400 });
  fireEvent.pointerMove(from, { ...POINTER, ...spot });
  const indicator = document.querySelector("[data-panel-drop-indicator]")?.getAttribute("data-panel-drop-indicator") ?? null;
  await cancel?.();
  fireEvent.pointerUp(from, { ...POINTER, ...spot });
  await flush();
  return indicator;
}

export const titleBar = (id: string) => document.querySelector(`[data-panel-titlebar="${id}"]`)!;
export const card = (id: string) => document.querySelector(`[data-dock-card="${id}"]`)!;

/** Moves a separator by `delta` pixels in one drag. */
export async function slide(separator: Element, delta: { x?: number; y?: number }, { release = "pointerUp" }: { release?: "pointerUp" | "pointerCancel" } = {}) {
  fireEvent.pointerDown(separator, { ...POINTER, clientX: 500, clientY: 500 });
  fireEvent.pointerMove(separator, { ...POINTER, clientX: 500 + (delta.x ?? 0), clientY: 500 + (delta.y ?? 0) });
  fireEvent[release](separator, POINTER);
  await flush();
}
