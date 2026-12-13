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
  await page.route("**/api/overlays/host", (route) => route.fulfill({ json: { state: "stopped", editing: false } }));
  await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
  const editor = page.locator("section").filter({ has: page.getByRole("heading", { name: "Overlay layout", exact: true }) });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await expect(editor.getByText("Loading overlay layout…")).toBeHidden({ timeout: 15_000 });
  return {
    editor,
    rows: editor.getByRole("listitem"),
    add: editor.getByRole("button", { name: "Add widget", exact: true }),
    save: editor.getByRole("button", { name: "Save layout", exact: true }),
    // The labels wrap their <select>, so the accessible name includes every option: match by label text.
    widgetSelect: editor.locator("label", { hasText: "Widget" }).locator("select"),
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

  test("server-only run hides the desktop overlay controls and layout editor", async ({ page }) => {
    const hostStatus = page.waitForResponse((response) => response.url().endsWith("/api/overlays/host"));
    await page.goto("/overlays/streaming", { waitUntil: "domcontentloaded" });
    expect(await (await hostStatus).json()).toMatchObject({ state: "unsupported" });
    await expect(page.getByRole("button", { name: "Copy URL" }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Overlay layout", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Start overlays" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Game overlay" })).toHaveCount(0);
  });

  // S3. The seeded data directory never saved a layout; the key is removed to reproduce that state.
  // The harness cannot restart the shared server, so persistence is proven through settings.json on
  // disk plus a brand-new browser context (no shared client cache) that reads it back from the API.
  test("S3 empty layout, add and save a placement, placement persists", async ({ page, browser, request }) => {
    setStoredLayout(undefined);
    expect(await getLayout(request)).toEqual({ version: 1, unit: "metric", placements: [] });

    const gameOverlay = await openGameOverlay(page);
    await expect(gameOverlay.editor.getByText("No widgets placed yet.")).toBeVisible();
    await expect(gameOverlay.rows).toHaveCount(0);
    await expect(gameOverlay.save).toBeDisabled();

    await gameOverlay.widgetSelect.selectOption({ label: "Fuel" });
    await gameOverlay.add.click();
    await expect(gameOverlay.rows).toHaveCount(1);
    await expect(gameOverlay.rows.first()).toContainText("Fuel");
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeVisible();
    await gameOverlay.save.click();
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeHidden();

    const onDisk = readSettings().overlayLayout as StoredLayout;
    expect(onDisk.placements).toHaveLength(1);
    expect(onDisk.placements[0]).toMatchObject({ widget: "fuel", enabled: true });

    await page.reload({ waitUntil: "domcontentloaded" });
    const reloaded = await openGameOverlay(page);
    await expect(reloaded.rows).toHaveCount(1);
    await expect(reloaded.rows.first()).toContainText("Fuel");

    const fresh = await newGameOverlayContext(browser);
    try {
      const freshGameOverlay = await openGameOverlay(fresh.page);
      await expect(freshGameOverlay.rows).toHaveCount(1);
      await expect(freshGameOverlay.rows.first()).toContainText("Fuel");
      expect((await getLayout(fresh.context.request)).placements).toHaveLength(1);
    } finally {
      await fresh.context.close();
    }
  });

  // S4. Unknown widget id in settings.json is dropped; a save in context A reaches context B through
  // the layout notification without a reload; one save produces exactly one notification.
  test("S4 second context sees a saved change without reload; unknown placement is dropped", async ({ page, browser, request }) => {
    setStoredLayout({ ...layoutOf(0), placements: [placement(0, "relative"), { ...placement(1), id: "e2e-unknown", widget: "hologram" }] });
    const seeded = await getLayout(request);
    expect(seeded.placements.map((entry) => entry.id)).toEqual(["e2e-placement-0"]);

    const a = await openGameOverlay(page);
    const other = await newGameOverlayContext(browser);
    try {
      const b = await openGameOverlay(other.page);
      await expect(a.rows).toHaveCount(1);
      await expect(b.rows).toHaveCount(1);
      await expect(b.rows.first()).toContainText("Relative");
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

      await a.widgetSelect.selectOption({ label: "Fuel" });
      await a.add.click();
      await expect(a.rows).toHaveCount(2);
      await a.save.click();

      await expect(b.rows).toHaveCount(2, { timeout: 15_000 });
      await expect(b.rows.nth(1)).toContainText("Fuel");
      await expect(other.page.getByText("Unsaved changes")).toBeHidden();
      await other.page.waitForTimeout(1_000);
      expect(await other.page.evaluate(() => (window as unknown as { __overlayLayoutUpdates: number }).__overlayLayoutUpdates)).toBe(1);

      const stored = await getLayout(request);
      expect(stored.placements.map((entry) => entry.widget)).toEqual(["relative", "fuel"]);
      expect(JSON.stringify(readSettings().overlayLayout)).not.toContain("hologram");
    } finally {
      await other.context.close();
    }
  });

  // S5. Server rejects over-limit and duplicate-id layouts without touching the stored one; the UI
  // disables Add at the limit and keeps its edits when a save is rejected.
  test("S5 limit disables Add; invalid PUTs return 400 invalid-layout; UI keeps edits on rejected save", async ({ page, request }) => {
    const full = layoutOf(MAX_PLACEMENTS);
    const accepted = await request.put("/api/overlays/layout", { data: full });
    expect(accepted.status(), "24 placements are accepted").toBe(200);
    expect(await getLayout(request)).toEqual(full);

    const overLimit = await request.put("/api/overlays/layout", { data: layoutOf(MAX_PLACEMENTS + 1) });
    expect(overLimit.status()).toBe(400);
    expect(await overLimit.json()).toEqual({ error: "invalid-layout" });

    const duplicated = { ...full, placements: full.placements.map((entry, index) => (index === 1 ? { ...entry, id: full.placements[0]!.id } : entry)) };
    const duplicateResponse = await request.put("/api/overlays/layout", { data: duplicated });
    expect(duplicateResponse.status()).toBe(400);
    expect(await duplicateResponse.json()).toEqual({ error: "invalid-layout" });
    expect(await getLayout(request), "stored layout unchanged after rejected PUTs").toEqual(full);

    const gameOverlay = await openGameOverlay(page);
    await expect(gameOverlay.rows).toHaveCount(MAX_PLACEMENTS);
    await expect(gameOverlay.add).toBeDisabled();
    await expect(gameOverlay.editor.getByText(`Limit of ${MAX_PLACEMENTS} widgets reached. Remove one to add another.`)).toBeVisible();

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
    await page.route("**/api/overlays/host", (route) => route.fulfill({ json: { state: "stopped", editing: false } }));
    await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/overlays\/streaming$/);
    await expect(page.getByRole("button", { name: "Copy URL" }).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("heading", { name: "Overlay layout", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Game overlay" })).toHaveCount(0);
  });
});
