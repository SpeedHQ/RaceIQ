import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Starting states for overlay specs. Layouts live in the data directory's settings.json, which the
 * server re-reads on every request, so tests write the state on disk and restore it after.
 */

const HOST_STOPPED = { state: "stopped", editing: false, monitors: [], hideHotkey: "Alt+1", hideHotkeyRegistered: true, talkKey: null, talkKeyRegistered: null };
/** Game whose layout is displayed after `setActiveLayout`. */
const DISPLAYED_GAME = "acc";
const ACTIVE_LAYOUT_ID = "e2e-active-layout";

const OVERLAY_KEYS = ["overlayLayout", "overlayPresets", "overlayActiveLayouts", "overlayLastGameId", "experimentWidgetOfferDismissed"] as const;
type OverlayState = Partial<Record<(typeof OVERLAY_KEYS)[number], unknown>>;

type StoredPlacement = { id: string; widget: string; x: number; y: number; width: number; height: number; [key: string]: unknown };
type StoredLayout = { version: 1; unit: "metric" | "imperial"; placements: StoredPlacement[] };

export function placement(widget: string, x: number, y: number, width = 420, height = 260): StoredPlacement {
  return { id: `e2e-${widget}`, widget, enabled: true, monitor: null, x, y, width, height, opacity: 1 };
}

export function layoutOf(placements: StoredPlacement[]): StoredLayout {
  return { version: 1, unit: "metric", placements };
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
  function setActiveLayout(layout: StoredLayout): void {
    write({
      overlayPresets: [{ id: ACTIVE_LAYOUT_ID, gameId: DISPLAYED_GAME, name: "Test layout", layout, updatedAt: "2026-01-01T00:00:00.000Z" }],
      overlayActiveLayouts: { [DISPLAYED_GAME]: ACTIVE_LAYOUT_ID },
      overlayLastGameId: DISPLAYED_GAME,
    });
  }
  return { read, write, setActiveLayout };
}

export async function getDisplayedLayout(request: APIRequestContext): Promise<StoredLayout> {
  const response = await request.get("/api/overlays/displayed-layout");
  expect(response.ok(), "GET /api/overlays/displayed-layout").toBe(true);
  const { layout } = (await response.json()) as { layout: StoredLayout | null };
  expect(layout, "a layout is displayed").not.toBeNull();
  return layout!;
}

export async function openGameOverlay(page: Page) {
  // The editor only shows when RaceIQ Desktop hosts the backend, which this harness cannot launch;
  // report a stopped desktop host so the real layout API stays under test.
  await page.route("**/api/overlays/host", (route) => route.fulfill({ json: HOST_STOPPED }));
  await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
  const editor = page.locator("section").filter({ has: page.getByRole("heading", { name: "Overlay layout", exact: true }) });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  const preview = editor.getByRole("group", { name: "Layout preview", exact: true });
  return {
    unsaved: editor.getByText("Unsaved changes"),
    layoutSelect: page.getByRole("region", { name: "Layouts", exact: true }).getByLabel("Layout", { exact: true }),
    saveLayout: editor.getByRole("button", { name: "Save layout", exact: true }),
    previewBox: (title: string) => preview.getByRole("button", { name: title, exact: true }),
  };
}
