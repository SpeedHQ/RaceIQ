import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";

/**
 * Starting states for overlay specs. Layouts live in the data directory's settings.json, which the
 * server re-reads on every request, so tests write the state on disk and restore it after.
 */

export const HOST_STOPPED = { state: "stopped", editing: false, monitors: [], hideHotkey: "Alt+1", hideHotkeyRegistered: true, talkKey: null, talkKeyRegistered: null };
/** Game whose layout is displayed after `setActiveLayout`. */
export const DISPLAYED_GAME = "acc";
const ACTIVE_LAYOUT_ID = "e2e-active-layout";

const OVERLAY_KEYS = ["overlayLayout", "overlayPresets", "overlayActiveLayouts", "overlayLastGameId", "experimentWidgetOfferDismissed"] as const;
type OverlayState = Partial<Record<(typeof OVERLAY_KEYS)[number], unknown>>;

export type StoredPlacement = { id: string; widget: string; x: number; y: number; width: number; height: number; [key: string]: unknown };
export type StoredLayout = { version: 1; unit: "metric" | "imperial"; placements: StoredPlacement[] };
export type StoredPreset = { id: string; gameId: string; name: string; layout: StoredLayout; updatedAt: string };
type ActiveLayout = { gameId: string; selection: string; layout: StoredLayout };

export function placement(widget: string, x: number, y: number, width = 420, height = 260): StoredPlacement {
  return { id: `e2e-${widget}`, widget, enabled: true, monitor: null, x, y, width, height, opacity: 1 };
}

export function layoutOf(placements: StoredPlacement[]): StoredLayout {
  return { version: 1, unit: "metric", placements };
}

export function storedPreset(id: string, gameId: string, name: string, layout: unknown): StoredPreset {
  return { id, gameId, name, layout: layout as StoredLayout, updatedAt: "2026-01-01T00:00:00.000Z" };
}

/** Overlay settings of one data directory. */
export function overlaySettings(dataDir: string) {
  const path = resolve(dataDir, "settings.json");
  const readAll = () => JSON.parse(readFileSync(path, "utf-8")) as Record<string, unknown>;

  function read(): OverlayState {
    const settings = readAll();
    return Object.fromEntries(OVERLAY_KEYS.filter((key) => key in settings).map((key) => [key, settings[key]]));
  }
  /** Replaces every overlay layout setting; an omitted key is removed, as in a new data directory. */
  function write(state: OverlayState): void {
    const settings = readAll();
    for (const key of OVERLAY_KEYS) delete settings[key];
    writeFileSync(path, JSON.stringify({ ...settings, ...state }, null, 2));
  }
  /** Makes `layout` the active saved layout of the displayed game. */
  function setActiveLayout(layout: unknown): void {
    write({
      overlayPresets: [storedPreset(ACTIVE_LAYOUT_ID, DISPLAYED_GAME, "Test layout", layout)],
      overlayActiveLayouts: { [DISPLAYED_GAME]: ACTIVE_LAYOUT_ID },
      overlayLastGameId: DISPLAYED_GAME,
    });
  }
  return { read, write, setActiveLayout };
}

export async function getActiveLayout(request: APIRequestContext, gameId: string): Promise<ActiveLayout> {
  const response = await request.get("/api/overlays/active-layout", { headers: { "X-Game-Id": gameId } });
  expect(response.ok(), "GET /api/overlays/active-layout").toBe(true);
  return (await response.json()) as ActiveLayout;
}

export async function getDisplayedLayout(request: APIRequestContext): Promise<StoredLayout> {
  const response = await request.get("/api/overlays/displayed-layout");
  expect(response.ok(), "GET /api/overlays/displayed-layout").toBe(true);
  const { layout } = (await response.json()) as { layout: StoredLayout | null };
  expect(layout, "a layout is displayed").not.toBeNull();
  return layout!;
}

export async function listPresets(request: APIRequestContext, gameId: string): Promise<StoredPreset[]> {
  const response = await request.get("/api/overlays/presets", { headers: { "X-Game-Id": gameId } });
  expect(response.ok(), "GET /api/overlays/presets").toBe(true);
  return ((await response.json()) as { presets: StoredPreset[] }).presets;
}

export async function openGameOverlay(page: Page) {
  // The editor only shows when RaceIQ Desktop hosts the backend, which this harness cannot launch;
  // report a stopped desktop host so the real layout API stays under test.
  await page.route("**/api/overlays/host", (route) => route.fulfill({ json: HOST_STOPPED }));
  await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
  const editor = page.locator("section").filter({ has: page.getByRole("heading", { name: "Overlay layout", exact: true }) });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  const controls = page.getByRole("region", { name: "Layouts", exact: true });
  await expect(controls).toBeVisible();
  const layoutSelect = controls.getByLabel("Layout", { exact: true });
  return {
    editor,
    controls,
    rows: editor.getByRole("listitem"),
    unsaved: editor.getByText("Unsaved changes"),
    gameSelect: controls.getByLabel("Game", { exact: true }),
    layoutSelect,
    shownLayout: layoutSelect.locator("option:checked"),
    savedLayout: (name: string): Locator => layoutSelect.locator('optgroup[label="Saved layouts"] option').filter({ hasText: new RegExp(`^${name}$`) }),
    useFor: controls.getByRole("button", { name: /^Use for / }),
    saveAs: controls.getByRole("button", { name: "Save as…", exact: true }),
    remove: controls.getByRole("button", { name: "Delete", exact: true }),
    nameInput: controls.getByLabel("Layout name", { exact: true }),
    saveCopy: controls.getByRole("button", { name: "Save copy", exact: true }),
    saveLayout: editor.getByRole("button", { name: "Save layout", exact: true }),
    // The label wraps its <select>, so the accessible name includes every option: match by label text.
    unitSelect: editor.locator("label", { hasText: "Layout units" }).locator("select"),
    select: (title: string) => editor.getByRole("button", { name: `Select: ${title}`, exact: true }),
    removeWidget: (title: string) => editor.getByRole("button", { name: `Remove: ${title}`, exact: true }),
  };
}

export type GameOverlay = Awaited<ReturnType<typeof openGameOverlay>>;

export function canvasUrl(width: number, height: number): string {
  return `/overlay?monitors=${encodeURIComponent(JSON.stringify([{ id: "e2e-monitor", x: 0, y: 0, width, height, primary: true }]))}`;
}
