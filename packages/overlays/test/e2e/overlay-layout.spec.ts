import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

/**
 * Game overlays S3-S5 (docs/plans/game-overlays-ui-plan.md, "End-to-end scenarios").
 * Real backend + real client. The layout lives in the data directory's settings.json, which the
 * server re-reads on every request, so tests set the starting state on disk and restore it after.
 */

const SETTINGS_PATH = resolve(runtime.seeded.dataDir, "settings.json");
const MAX_PLACEMENTS = 24;
const HOST_STOPPED = { state: "stopped", editing: false, monitors: [], hideHotkey: "Alt+1", hideHotkeyRegistered: true, talkKey: null, talkKeyRegistered: null };

type StoredLayout = { version: 1; unit: "metric" | "imperial"; placements: Record<string, unknown>[] };

function readSettings(): Record<string, unknown> {
  return JSON.parse(readFileSync(SETTINGS_PATH, "utf-8")) as Record<string, unknown>;
}

/** Writes `overlayLayout` into settings.json; `undefined` removes the key (a data dir that never saved one). */
function setStoredLayout(layout: unknown): void {
  const settings = readSettings();
  if (layout === undefined) delete settings.overlayLayout;
  else settings.overlayLayout = layout;
  writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2));
}

function placement(index: number, widget = "delta"): Record<string, unknown> {
  return { id: `e2e-placement-${index}`, widget, enabled: true, monitor: null, x: index * 10, y: index * 10, width: 420, height: 260, opacity: 1 };
}

function layoutOf(count: number, unit: "metric" | "imperial" = "metric"): StoredLayout {
  return { version: 1, unit, placements: Array.from({ length: count }, (_, index) => placement(index)) };
}

async function getLayout(request: APIRequestContext): Promise<StoredLayout> {
  const response = await request.get("/api/overlays/layout");
  expect(response.ok(), "GET /api/overlays/layout").toBe(true);
  return (await response.json()) as StoredLayout;
}

async function openGameOverlay(page: Page) {
  // The layout editor only shows when RaceIQ Desktop hosts the backend, which this harness cannot
  // launch; report a stopped desktop host so the real layout API stays under test.
  await page.route("**/api/overlays/host", (route) => route.fulfill({ json: HOST_STOPPED }));
  await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
  const editor = page.locator("section").filter({ has: page.getByRole("heading", { name: "Overlay layout", exact: true }) });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await expect(editor.getByText("Loading overlay layout…")).toBeHidden({ timeout: 15_000 });
  return {
    editor,
    rows: editor.getByRole("listitem"),
    add: editor.getByRole("button", { name: "Add widget", exact: true }),
    preview: editor.getByRole("group", { name: "Layout preview", exact: true }),
    box: (title: string) => editor.getByRole("group", { name: "Layout preview", exact: true }).getByRole("button", { name: title, exact: true }),
    select: (title: string) => editor.getByRole("button", { name: `Select: ${title}`, exact: true }),
    removeWidget: (title: string) => editor.getByRole("button", { name: `Remove: ${title}`, exact: true }),
    save: editor.getByRole("button", { name: "Save layout", exact: true }),
    // The label wraps its <select>, so the accessible name includes every option: match by label text.
    unitSelect: editor.locator("label", { hasText: "Layout units" }).locator("select"),
  };
}

async function newGameOverlayContext(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  return { context, page: await context.newPage() };
}

test.describe.configure({ mode: "serial" });

test.describe("game overlays layout", () => {
  test.setTimeout(120_000);
  let original: unknown;

  test.beforeAll(() => {
    original = readSettings().overlayLayout;
  });
  test.afterEach(() => {
    setStoredLayout(original);
  });

  test("server-only run explains that game overlays need RaceIQ Desktop and offers no overlay controls", async ({ page }) => {
    const hostStatus = page.waitForResponse((response) => response.url().endsWith("/api/overlays/host"));
    await page.goto("/overlays/streaming", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Copy URL" }).first()).toBeVisible({ timeout: 30_000 });
    await page.getByRole("link", { name: "Game overlay" }).click();
    await expect(page).toHaveURL(/\/overlays\/game$/);
    expect(await (await hostStatus).json()).toMatchObject({ state: "unsupported" });
    await expect(page.getByRole("heading", { name: "Install RaceIQ Desktop to use the game overlay" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open the release page" })).toHaveAttribute("href", "https://github.com/SpeedHQ/RaceIQ/releases/latest");
    await expect(page.getByRole("heading", { name: "Overlay layout", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Start overlays" })).toHaveCount(0);
  });

  // S3. The seeded data directory never saved a layout; the key is removed to reproduce that state.
  // The harness cannot restart the shared server, so persistence is proven through settings.json on
  // disk plus a brand-new browser context (no shared client cache) that reads it back from the API.
  test("S3 empty layout has no add control; a seeded layout edited in the preview saves and persists", async ({ page, browser, request }) => {
    setStoredLayout(undefined);
    expect(await getLayout(request)).toEqual({ version: 1, unit: "metric", placements: [] });

    const empty = await openGameOverlay(page);
    await expect(empty.editor.getByText("No widgets placed yet.")).toBeVisible();
    await expect(empty.rows).toHaveCount(0);
    await expect(empty.add).toHaveCount(0);
    await expect(empty.save).toBeDisabled();

    setStoredLayout({ ...layoutOf(0), placements: [placement(0, "fuel"), placement(1, "relative")] });
    await page.reload({ waitUntil: "domcontentloaded" });
    const gameOverlay = await openGameOverlay(page);
    await expect(gameOverlay.rows).toHaveCount(2);
    await expect(gameOverlay.box("Fuel")).toBeVisible();
    await expect(gameOverlay.box("Relative")).toBeVisible();

    await gameOverlay.select("Relative").click();
    await gameOverlay.removeWidget("Relative").click();
    await expect(gameOverlay.rows).toHaveCount(1);
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeVisible();
    await gameOverlay.save.click();
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeHidden();

    const onDisk = readSettings().overlayLayout as StoredLayout;
    expect(onDisk.placements).toHaveLength(1);
    expect(onDisk.placements[0]).toMatchObject({ widget: "fuel", enabled: true });

    await page.reload({ waitUntil: "domcontentloaded" });
    const reloaded = await openGameOverlay(page);
    await expect(reloaded.rows).toHaveCount(1);
    await expect(reloaded.box("Fuel")).toBeVisible();

    const fresh = await newGameOverlayContext(browser);
    try {
      const freshGameOverlay = await openGameOverlay(fresh.page);
      await expect(freshGameOverlay.rows).toHaveCount(1);
      await expect(freshGameOverlay.box("Fuel")).toBeVisible();
      expect((await getLayout(fresh.context.request)).placements).toHaveLength(1);
    } finally {
      await fresh.context.close();
    }
  });

  // S4. Unknown widget id in settings.json is dropped; a save in context A reaches context B through
  // the layout notification without a reload; one save produces exactly one notification.
  test("S4 second context sees a saved change without reload; unknown placement is dropped", async ({ page, browser, request }) => {
    setStoredLayout({ ...layoutOf(0), placements: [placement(0, "relative"), placement(1, "fuel"), { ...placement(2), id: "e2e-unknown", widget: "hologram" }] });
    const seeded = await getLayout(request);
    expect(seeded.placements.map((entry) => entry.id)).toEqual(["e2e-placement-0", "e2e-placement-1"]);

    const a = await openGameOverlay(page);
    const other = await newGameOverlayContext(browser);
    try {
      const b = await openGameOverlay(other.page);
      await expect(a.rows).toHaveCount(2);
      await expect(b.rows).toHaveCount(2);
      await expect(b.box("Relative")).toBeVisible();
      await expect(b.box("Fuel")).toBeVisible();
      await expect(other.page.getByText("hologram")).toHaveCount(0);

      await other.page.evaluate(() => new Promise<void>((resolveOpen, reject) => {
        const counter = window as unknown as { __overlayLayoutUpdates: number };
        counter.__overlayLayoutUpdates = 0;
        const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
        socket.onmessage = (event) => {
          if (typeof event.data === "string" && event.data.includes('"overlay-layout-updated"')) counter.__overlayLayoutUpdates++;
        };
        socket.onopen = () => resolveOpen();
        socket.onerror = () => reject(new Error("WebSocket failed to open"));
      }));

      await a.select("Fuel").click();
      await a.removeWidget("Fuel").click();
      await expect(a.rows).toHaveCount(1);
      await a.save.click();

      await expect(b.rows).toHaveCount(1, { timeout: 15_000 });
      await expect(b.box("Fuel")).toHaveCount(0);
      await expect(b.box("Relative")).toBeVisible();
      await expect(other.page.getByText("Unsaved changes")).toBeHidden();
      await other.page.waitForTimeout(1_000);
      expect(await other.page.evaluate(() => (window as unknown as { __overlayLayoutUpdates: number }).__overlayLayoutUpdates)).toBe(1);

      const stored = await getLayout(request);
      expect(stored.placements.map((entry) => entry.widget)).toEqual(["relative"]);
      expect(JSON.stringify(readSettings().overlayLayout)).not.toContain("hologram");
    } finally {
      await other.context.close();
    }
  });

  // S5. The dashboard layout page has no Add widget control (widgets are added in the on-screen editor) and keeps its edits when a save is rejected. Server-side
  // limit/duplicate validation lives in apps/backend/test/overlays/layout-routes.test.ts.
  test("S5 layout page has no Add widget button; UI keeps edits on rejected save", async ({ page, request }) => {
    const full = layoutOf(MAX_PLACEMENTS);
    setStoredLayout(full);
    expect(await getLayout(request)).toEqual(full);

    const duplicated = { ...full, placements: full.placements.map((entry, index) => (index === 1 ? { ...entry, id: full.placements[0]!.id } : entry)) };

    const gameOverlay = await openGameOverlay(page);
    await expect(gameOverlay.rows).toHaveCount(MAX_PLACEMENTS);
    await expect(gameOverlay.add).toHaveCount(0);

    // The editor cannot build an invalid layout, so the save is forwarded to the real server with a
    // duplicated id; the 400 the UI shows is the server's own answer.
    await page.route("**/api/overlays/layout", async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      await route.continue({ postData: JSON.stringify(duplicated), headers: { ...route.request().headers(), "content-type": "application/json" } });
    });
    await gameOverlay.unitSelect.selectOption("imperial");
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeVisible();
    const rejected = page.waitForResponse((response) => response.url().endsWith("/api/overlays/layout") && response.request().method() === "PUT");
    await gameOverlay.save.click();
    expect((await rejected).status()).toBe(400);

    await expect(gameOverlay.editor.getByRole("alert")).toHaveText("The layout could not be saved. Your edits are kept; check the values and try again.");
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeVisible();
    await expect(gameOverlay.unitSelect).toHaveValue("imperial");
    await expect(gameOverlay.rows).toHaveCount(MAX_PLACEMENTS);
    expect(await getLayout(request), "stored layout unchanged after rejected UI save").toEqual(full);
  });

  test("released builds without the game overlays flag hide the desktop overlay controls but keep OBS overlays", async ({ page }) => {
    await page.route("**/api/auth/status", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { features: Record<string, boolean> };
      await route.fulfill({ response, json: { ...body, features: { ...body.features, gameOverlays: false } } });
    });
    await page.route("**/api/overlays/host", (route) => route.fulfill({ json: HOST_STOPPED }));
    await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/overlays\/streaming$/);
    await expect(page.getByRole("button", { name: "Copy URL" }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Overlay layout", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Game overlay" })).toHaveCount(0);
  });
});
