import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

import { HOST_STOPPED, getDisplayedLayout, layoutOf, openGameOverlay, overlaySettings, placement, type StoredLayout, type StoredPreset } from "./support/overlay-settings";

/**
 * Game overlays S3-S5 (docs/plans/game-overlays-ui-plan.md, "End-to-end scenarios").
 * Real backend + real client.
 */

const MAX_PLACEMENTS = 24;
const settings = overlaySettings(runtime.seeded.dataDir);

function fullLayout(): StoredLayout {
  return layoutOf(Array.from({ length: MAX_PLACEMENTS }, (_, index) => ({ ...placement("delta", index * 10, index * 10), id: `e2e-placement-${index}` })));
}

function previewBox(gameOverlay: { editor: Locator }, title: string): Locator {
  return gameOverlay.editor.getByRole("group", { name: "Layout preview", exact: true }).getByRole("button", { name: title, exact: true });
}

async function newGameOverlayContext(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  return { context, page: await context.newPage() };
}

test.describe.configure({ mode: "serial" });

test.describe("game overlays layout", () => {
  test.setTimeout(120_000);
  let original: ReturnType<typeof settings.read>;

  test.beforeAll(() => { original = settings.read(); });
  test.afterEach(() => settings.write(original));

  test("server-only run explains that game overlays need RaceIQ Desktop and offers no overlay controls", async ({ page }) => {
    await page.goto("/overlays/streaming", { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("button", { name: "Copy URL" }).first()).toBeVisible({ timeout: 30_000 });
    const hostStatus = page.waitForResponse((response) => response.url().endsWith("/api/overlays/host"));
    await page.getByRole("link", { name: "Game overlay" }).click();
    await expect(page).toHaveURL(/\/overlays\/game$/);
    expect(await (await hostStatus).json()).toMatchObject({ state: "unsupported" });
    await expect(page.getByRole("heading", { name: "Install RaceIQ Desktop to use the game overlay" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Open the release page" })).toHaveAttribute("href", "https://github.com/SpeedHQ/RaceIQ/releases/latest");
    await expect(page.getByRole("heading", { name: "Overlay layout", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Start overlays" })).toHaveCount(0);
  });

  // The harness cannot restart the shared server, so persistence is proven through settings.json on
  // disk plus a brand-new browser context (no shared client cache) that reads it back from the API.
  test("S3 empty layout has no add control; a seeded layout edited in the preview saves and persists", async ({ page, browser, request }) => {
    settings.setActiveLayout(layoutOf([]));

    const empty = await openGameOverlay(page);
    await expect(empty.editor.getByText("No widgets placed yet.")).toBeVisible();
    await expect(empty.rows).toHaveCount(0);
    await expect(empty.editor.getByRole("button", { name: "Add widget", exact: true })).toHaveCount(0);
    await expect(empty.saveLayout).toBeDisabled();

    settings.setActiveLayout(layoutOf([placement("fuel", 0, 0), placement("relative", 10, 10)]));
    await page.reload({ waitUntil: "domcontentloaded" });
    const gameOverlay = await openGameOverlay(page);
    await expect(gameOverlay.rows).toHaveCount(2);
    await expect(previewBox(gameOverlay, "Fuel")).toBeVisible();
    await expect(previewBox(gameOverlay, "Relative")).toBeVisible();

    await gameOverlay.select("Relative").click();
    await gameOverlay.removeWidget("Relative").click();
    await expect(gameOverlay.rows).toHaveCount(1);
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeVisible();
    await gameOverlay.saveLayout.click();
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeHidden();

    const onDisk = (settings.read().overlayPresets as StoredPreset[])[0]!.layout;
    expect(onDisk.placements).toHaveLength(1);
    expect(onDisk.placements[0]).toMatchObject({ widget: "fuel", enabled: true });

    await page.reload({ waitUntil: "domcontentloaded" });
    const reloaded = await openGameOverlay(page);
    await expect(reloaded.rows).toHaveCount(1);
    await expect(previewBox(reloaded, "Fuel")).toBeVisible();

    const fresh = await newGameOverlayContext(browser);
    try {
      const freshGameOverlay = await openGameOverlay(fresh.page);
      await expect(freshGameOverlay.rows).toHaveCount(1);
      await expect(previewBox(freshGameOverlay, "Fuel")).toBeVisible();
      expect((await getDisplayedLayout(fresh.context.request)).placements).toHaveLength(1);
    } finally {
      await fresh.context.close();
    }
  });

  // S4. Unknown widget id in settings.json is dropped; a save in context A reaches context B through
  // the layout notification without a reload; one save produces exactly one notification.
  test("S4 second context sees a saved change without reload; unknown placement is dropped", async ({ page, browser, request }) => {
    settings.setActiveLayout(layoutOf([placement("relative", 0, 0), placement("fuel", 10, 10), placement("hologram", 20, 20)]));
    const seeded = await getDisplayedLayout(request);
    expect(seeded.placements.map((entry) => entry.id)).toEqual(["e2e-relative", "e2e-fuel"]);

    const a = await openGameOverlay(page);
    const other = await newGameOverlayContext(browser);
    try {
      const b = await openGameOverlay(other.page);
      await expect(a.rows).toHaveCount(2);
      await expect(b.rows).toHaveCount(2);
      await expect(previewBox(b, "Relative")).toBeVisible();
      await expect(previewBox(b, "Fuel")).toBeVisible();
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
      await a.saveLayout.click();

      await expect(b.rows).toHaveCount(1, { timeout: 15_000 });
      await expect(previewBox(b, "Fuel")).toHaveCount(0);
      await expect(previewBox(b, "Relative")).toBeVisible();
      await expect(other.page.getByText("Unsaved changes")).toBeHidden();
      await other.page.waitForTimeout(1_000);
      expect(await other.page.evaluate(() => (window as unknown as { __overlayLayoutUpdates: number }).__overlayLayoutUpdates)).toBe(1);

      const stored = await getDisplayedLayout(request);
      expect(stored.placements.map((entry) => entry.widget)).toEqual(["relative"]);
      expect(JSON.stringify(settings.read().overlayPresets)).not.toContain("hologram");
    } finally {
      await other.context.close();
    }
  });

  // S5. The dashboard layout page has no Add widget control (widgets are added in the on-screen editor) and keeps its edits when a save is rejected. Server-side
  // limit/duplicate validation lives in packages/overlays/test/integration/preset-routes.test.ts.
  test("S5 layout page has no Add widget button; UI keeps edits on rejected save", async ({ page, request }) => {
    const full = fullLayout();
    settings.setActiveLayout(full);
    expect(await getDisplayedLayout(request)).toEqual(full);

    const duplicated = { ...full, placements: full.placements.map((entry, index) => (index === 1 ? { ...entry, id: full.placements[0]!.id } : entry)) };

    const gameOverlay = await openGameOverlay(page);
    await expect(gameOverlay.rows).toHaveCount(MAX_PLACEMENTS);
    await expect(gameOverlay.editor.getByRole("button", { name: "Add widget", exact: true })).toHaveCount(0);

    // The editor cannot build an invalid layout, so the save is forwarded to the real server with a
    // duplicated id; the 400 the UI shows is the server's own answer.
    await page.route("**/api/overlays/presets/*", async (route) => {
      if (route.request().method() !== "PUT") return route.continue();
      await route.continue({ postData: JSON.stringify({ name: "Test layout", layout: duplicated }), headers: { ...route.request().headers(), "content-type": "application/json" } });
    });
    await gameOverlay.unitSelect.selectOption("imperial");
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeVisible();
    const rejected = page.waitForResponse((response) => response.url().includes("/api/overlays/presets/") && response.request().method() === "PUT");
    await gameOverlay.saveLayout.click();
    expect((await rejected).status()).toBe(400);

    await expect(gameOverlay.editor.getByRole("alert")).toHaveText("The layout could not be saved. Your edits are kept; check the values and try again.");
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeVisible();
    await expect(gameOverlay.unitSelect).toHaveValue("imperial");
    await expect(gameOverlay.rows).toHaveCount(MAX_PLACEMENTS);
    expect(await getDisplayedLayout(request), "stored layout unchanged after rejected UI save").toEqual(full);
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
