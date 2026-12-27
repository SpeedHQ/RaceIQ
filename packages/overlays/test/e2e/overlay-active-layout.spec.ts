import { rm } from "node:fs/promises";
import { expect, test } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

import { buildLiveGameBackend, liveGameBinary, LiveGameRuntime } from "./support/live-game-runtime";
import {
  HOST_STOPPED,
  canvasUrl,
  getActiveLayout,
  layoutOf,
  listPresets,
  openGameOverlay,
  overlaySettings,
  placement,
  storedPreset,
} from "./support/overlay-settings";

/**
 * Active overlay layout per game E1-E8 (docs/plans/overlay-active-layout-ui-plan.md, "End-to-end scenarios").
 * Real backend and client; only the desktop host status is mocked. E3 and E6 change the running game,
 * so they run on a backend of their own.
 */

const GAME_A = "acc";
const GAME_B = "f1-2025";
const CANVAS = { width: 1600, height: 1000 };
const settings = overlaySettings(runtime.seeded.dataDir);

test.describe.configure({ mode: "serial" });

test.describe("active overlay layout per game", () => {
  test.setTimeout(120_000);
  let original: ReturnType<typeof settings.read>;

  test.beforeAll(() => { original = settings.read(); });
  test.beforeEach(() => settings.write({}));
  test.afterEach(() => settings.write(original));

  test("E1 with nothing stored the Race starter is active in every game", async ({ page }) => {
    const gameOverlay = await openGameOverlay(page);
    for (const gameId of [GAME_A, GAME_B]) {
      await gameOverlay.gameSelect.selectOption(gameId);
      await expect(gameOverlay.shownLayout).toHaveText("Race starter · Active");
      await expect(gameOverlay.rows.first()).toBeVisible();
      await expect(gameOverlay.useFor).toHaveCount(0);
    }
  });

  test("E2 a layout activated for one game survives a reload and leaves other games alone", async ({ page, request }) => {
    const gameOverlay = await openGameOverlay(page);
    await gameOverlay.gameSelect.selectOption(GAME_A);
    await gameOverlay.layoutSelect.selectOption({ label: "Practice starter" });
    await expect(gameOverlay.shownLayout).toHaveText("Practice starter");
    await gameOverlay.useFor.click();
    await expect(gameOverlay.shownLayout).toHaveText("Practice starter · Active");
    await expect(gameOverlay.useFor).toHaveCount(0);

    const reloaded = await openGameOverlay(page);
    await reloaded.gameSelect.selectOption(GAME_A);
    await expect(reloaded.shownLayout).toHaveText("Practice starter · Active");
    await reloaded.gameSelect.selectOption(GAME_B);
    await expect(reloaded.shownLayout).toHaveText("Race starter · Active");
    expect((await getActiveLayout(request, GAME_A)).selection).toBe("starter:practice");
    expect((await getActiveLayout(request, GAME_B)).selection).toBe("starter:race");
  });

  test("E4 the layout kept before layouts were per game is active in every game", async ({ page }) => {
    const single = layoutOf([placement("delta", 100, 100)]);
    settings.write({ overlayLayout: single });
    const gameOverlay = await openGameOverlay(page);
    const gameIds = await gameOverlay.gameSelect.locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
    expect(gameIds.length).toBeGreaterThanOrEqual(2);
    for (const gameId of gameIds) {
      await gameOverlay.gameSelect.selectOption(gameId);
      await expect(gameOverlay.shownLayout, gameId).toHaveText("My layout · Active");
      await expect(gameOverlay.rows).toHaveText(["Delta"]);
    }
    expect(settings.read().overlayLayout).toEqual(single);
  });

  test("E5 deleting the active layout makes the Race starter active", async ({ page, request }) => {
    settings.setActiveLayout(layoutOf([placement("delta", 100, 100)]));
    const gameOverlay = await openGameOverlay(page);
    await expect(gameOverlay.gameSelect).toHaveValue(GAME_A);
    await expect(gameOverlay.shownLayout).toHaveText("Test layout · Active");
    await gameOverlay.remove.click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(gameOverlay.shownLayout).toHaveText("Race starter · Active");
    expect((await getActiveLayout(request, GAME_A)).selection).toBe("starter:race");
  });

  test("E7 saving an edited starter activates a copy and leaves the starter unchanged", async ({ page, request }) => {
    const gameOverlay = await openGameOverlay(page);
    await gameOverlay.gameSelect.selectOption(GAME_A);
    await expect(gameOverlay.shownLayout).toHaveText("Race starter · Active");
    const starter = (await getActiveLayout(request, GAME_A)).layout;
    await expect(gameOverlay.rows).toHaveCount(starter.placements.length);
    await expect(gameOverlay.editor.getByText(/Saving your changes creates a copy and uses it for/)).toBeVisible();

    await gameOverlay.rows.first().getByRole("button").click();
    await gameOverlay.editor.getByRole("button", { name: /^Remove: / }).click();
    await gameOverlay.saveLayout.click();
    await expect(gameOverlay.unsaved).toBeHidden();
    await expect(gameOverlay.savedLayout("Race starter · Active")).toHaveCount(1);
    await expect(gameOverlay.rows).toHaveCount(starter.placements.length - 1);

    const [copy] = await listPresets(request, GAME_A);
    const active = await getActiveLayout(request, GAME_A);
    expect(copy).toMatchObject({ id: active.selection, name: "Race starter" });
    expect(active.layout.placements).toEqual(starter.placements.slice(1));

    await gameOverlay.layoutSelect.selectOption("starter:race");
    await expect(gameOverlay.rows).toHaveCount(starter.placements.length);

    await gameOverlay.unitSelect.selectOption("imperial");
    await gameOverlay.saveLayout.click();
    await expect(gameOverlay.savedLayout("Race starter 2 · Active")).toHaveCount(1);
    expect((await getActiveLayout(request, GAME_A)).layout.unit).toBe("imperial");
  });

  test("a starter copy past the limit shows the reason and keeps the edits", async ({ page, request }) => {
    const layout = layoutOf([placement("delta", 100, 100)]);
    settings.write({ overlayPresets: Array.from({ length: 16 }, (_, index) => storedPreset(`e2e-${index}`, GAME_A, `Layout ${index}`, layout)), overlayLastGameId: GAME_A });
    const gameOverlay = await openGameOverlay(page);
    await gameOverlay.unitSelect.selectOption("imperial");
    await gameOverlay.saveLayout.click();
    await expect(gameOverlay.editor.getByRole("alert")).toHaveText("You can save up to 16 layouts per game. Delete one first.");
    await expect(gameOverlay.unsaved).toBeVisible();
    await expect(gameOverlay.unitSelect).toHaveValue("imperial");
    await expect(gameOverlay.shownLayout).toHaveText("Race starter · Active");
    expect(await listPresets(request, GAME_A)).toHaveLength(16);
  });

  test("a copy that is saved but not activated is shown and can be activated", async ({ page, request }) => {
    settings.write({ overlayLastGameId: GAME_A });
    const gameOverlay = await openGameOverlay(page);
    // The request is forwarded with an unknown layout, so the failure is the server's own answer.
    await page.route("**/api/overlays/active-layout", (route) => route.request().method() === "PUT"
      ? route.continue({ postData: JSON.stringify({ selection: "missing" }) })
      : route.continue());
    await gameOverlay.unitSelect.selectOption("imperial");
    await gameOverlay.saveLayout.click();
    await expect(gameOverlay.editor.getByRole("alert")).toContainText("was saved, but could not be made active");
    await expect(gameOverlay.savedLayout("Race starter")).toHaveCount(1);
    await expect(gameOverlay.unsaved).toBeHidden();
    expect((await getActiveLayout(request, GAME_A)).selection).toBe("starter:race");

    await page.unroute("**/api/overlays/active-layout");
    await gameOverlay.useFor.click();
    await expect(gameOverlay.savedLayout("Race starter · Active")).toHaveCount(1);
    await expect(gameOverlay.editor.getByRole("alert")).toHaveCount(0);
  });

  test("changing game or layout with unsaved edits asks to stay, discard or save", async ({ page, request }) => {
    settings.setActiveLayout(layoutOf([placement("delta", 100, 100)]));
    const gameOverlay = await openGameOverlay(page);
    const dialog = page.getByRole("dialog");
    await expect(gameOverlay.shownLayout).toHaveText("Test layout · Active");

    await gameOverlay.unitSelect.selectOption("imperial");
    await gameOverlay.gameSelect.selectOption(GAME_B);
    await expect(dialog).toContainText("Save your changes?");
    await dialog.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(gameOverlay.gameSelect).toHaveValue(GAME_A);
    await expect(gameOverlay.unitSelect).toHaveValue("imperial");

    await gameOverlay.layoutSelect.selectOption("starter:practice");
    await dialog.getByRole("button", { name: "Discard changes", exact: true }).click();
    await expect(gameOverlay.shownLayout).toHaveText("Practice starter");
    expect((await getActiveLayout(request, GAME_A)).layout.unit).toBe("metric");

    await gameOverlay.layoutSelect.selectOption({ label: "Test layout · Active" });
    await gameOverlay.unitSelect.selectOption("imperial");
    await gameOverlay.gameSelect.selectOption(GAME_B);
    await dialog.getByRole("button", { name: "Save layout", exact: true }).click();
    await expect(gameOverlay.gameSelect).toHaveValue(GAME_B);
    await expect(gameOverlay.shownLayout).toHaveText("Race starter · Active");
    expect((await getActiveLayout(request, GAME_A)).layout.unit).toBe("imperial");
  });

  test("E8 without a running game the last game's layout is drawn; without any game nothing is", async ({ page }) => {
    settings.setActiveLayout(layoutOf([placement("menu", 100, 100, 200, 60)]));
    await page.goto(canvasUrl(CANVAS.width, CANVAS.height), { waitUntil: "domcontentloaded" });
    const menu = page.getByRole("button", { name: "Open menu", exact: true });
    await expect(menu).toBeVisible({ timeout: 60_000 });

    settings.write({});
    const canvas = page.url();
    // A late request of the page being left would otherwise be taken for the new page's request.
    await page.goto("about:blank");
    const displayed = page.waitForResponse((response) => response.url().endsWith("/api/overlays/displayed-layout"));
    await page.goto(canvas, { waitUntil: "domcontentloaded" });
    expect(await (await displayed).json()).toEqual({ gameId: null, selection: null, layout: null });
    await expect(menu).toHaveCount(0);
  });
});

test.describe("active overlay layout while games run", () => {
  test.setTimeout(300_000);

  test.beforeAll(buildLiveGameBackend);
  test.afterAll(async () => { await rm(liveGameBinary, { force: true }); });

  test("E3 the overlay swaps to the layout of the game that starts, without a reload", async ({ browser }, testInfo) => {
    const live = await LiveGameRuntime.start(testInfo.outputPath("test-data-overlay-swap"), {
      overlayPresets: [
        storedPreset("layout-a", GAME_A, "Layout A", layoutOf([placement("menu", 100, 100, 200, 60)])),
        storedPreset("layout-b", GAME_B, "Layout B", layoutOf([placement("menu", 900, 100, 200, 60)])),
      ],
      overlayActiveLayouts: { [GAME_A]: "layout-a", [GAME_B]: "layout-b" },
    });
    const context = await browser.newContext({ baseURL: live.baseURL, viewport: CANVAS, deviceScaleFactor: 1 });
    try {
      const page = await context.newPage();
      await live.setRunningGame(GAME_A);
      await page.goto(canvasUrl(CANVAS.width, CANVAS.height), { waitUntil: "domcontentloaded" });
      const menu = page.getByRole("button", { name: "Open menu", exact: true });
      const left = async () => Math.round((await menu.boundingBox())?.x ?? -1);
      await expect(menu).toBeVisible({ timeout: 60_000 });
      const leftForA = await left();

      await live.setRunningGame(GAME_B);
      await expect.poll(left).toBe(leftForA + 800);
      await live.setRunningGame(null);
      await live.setRunningGame(GAME_A);
      await expect.poll(left).toBe(leftForA);
    } finally {
      await context.close();
      await live.stop();
    }
  });

  test("deleting a layout deletes the one the dialog opened for after another game starts", async ({ browser }, testInfo) => {
    const layout = layoutOf([placement("delta", 100, 100)]);
    const live = await LiveGameRuntime.start(testInfo.outputPath("test-data-overlay-delete"), {
      overlayPresets: [storedPreset("layout-a", GAME_A, "Same name", layout), storedPreset("layout-b", GAME_B, "Same name", layout)],
      overlayActiveLayouts: { [GAME_A]: "layout-a", [GAME_B]: "layout-b" },
    });
    const context = await browser.newContext({ baseURL: live.baseURL });
    try {
      const page = await context.newPage();
      await live.setRunningGame(GAME_A);
      const gameOverlay = await openGameOverlay(page);
      await expect(gameOverlay.shownLayout).toHaveText("Same name · Active");
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      const refreshed = page.waitForResponse(async (response) => response.url().endsWith("/api/overlays/displayed-layout")
        && ((await response.json()) as { gameId: string }).gameId === GAME_B);
      await live.setRunningGame(GAME_B);
      await refreshed;
      await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
      await expect(gameOverlay.gameSelect).toHaveValue(GAME_A);
      await expect(gameOverlay.shownLayout).toHaveText("Race starter · Active");
      expect((await getActiveLayout(context.request, GAME_B)).selection).toBe("layout-b");
    } finally {
      await context.close();
      await live.stop();
    }
  });

  test("E6 edits begun on screen for one game are saved to it after another game starts", async ({ browser }, testInfo) => {
    const layoutA = layoutOf([placement("delta", 100, 700)]);
    const layoutB = layoutOf([placement("fuel", 100, 700)]);
    const live = await LiveGameRuntime.start(testInfo.outputPath("test-data-overlay-editing"), {
      overlayPresets: [storedPreset("layout-a", GAME_A, "Layout A", layoutA), storedPreset("layout-b", GAME_B, "Layout B", layoutB)],
      overlayActiveLayouts: { [GAME_A]: "layout-a", [GAME_B]: "layout-b" },
    });
    const context = await browser.newContext({ baseURL: live.baseURL, viewport: CANVAS, deviceScaleFactor: 1 });
    try {
      const page = await context.newPage();
      await page.route("**/api/overlays/host", (route) => route.fulfill({ json: { ...HOST_STOPPED, state: "running", editing: true } }));
      await live.setRunningGame(GAME_A);
      await page.goto(canvasUrl(CANVAS.width, CANVAS.height), { waitUntil: "domcontentloaded" });
      const delta = page.getByRole("button", { name: "Move Delta", exact: true });
      await expect(delta).toBeVisible({ timeout: 60_000 });
      await expect(page.getByText(/^Editing Layout A for /)).toBeVisible();
      await delta.focus();
      await page.keyboard.press("ArrowRight");
      await expect(page.getByText("Unsaved changes")).toBeVisible();

      // Without RaceIQ Desktop the server does not hold the edited game, so the page itself must.
      const refreshed = page.waitForResponse(async (response) => response.url().endsWith("/api/overlays/displayed-layout")
        && ((await response.json()) as { gameId: string }).gameId === GAME_B);
      await live.setRunningGame(GAME_B);
      await refreshed;
      await expect(page.getByText(/^Editing Layout A for /)).toBeVisible();
      await expect(delta).toBeVisible();

      await page.getByRole("button", { name: "Save layout", exact: true }).click();
      await expect(page.getByText(/^Editing Layout B for /)).toBeVisible();
      expect((await getActiveLayout(context.request, GAME_A)).layout.placements).toMatchObject([{ widget: "delta", x: 101, y: 700 }]);
      expect((await getActiveLayout(context.request, GAME_B)).layout).toEqual(layoutB);
    } finally {
      await context.close();
      await live.stop();
    }
  });
});
