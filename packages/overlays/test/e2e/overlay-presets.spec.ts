import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

import {
  HOST_STOPPED,
  getActiveLayout,
  layoutOf,
  listPresets,
  openGameOverlay,
  overlaySettings,
  placement,
  type GameOverlay,
} from "./support/overlay-settings";

/**
 * Saved overlay layouts E1-E6 (docs/plans/overlay-presets-ui-plan.md, "End-to-end").
 * Real backend + real client; only the desktop host status is mocked.
 */

const PRACTICE_WIDGETS = ["menu", "timing", "delta", "segments", "sectors", "laps", "pace", "inputs", "brakepoints", "throttlepoints", "trackmap", "tires"];
const settings = overlaySettings(runtime.seeded.dataDir);

async function saveCopyAs(gameOverlay: GameOverlay, name: string) {
  await gameOverlay.saveAs.click();
  await gameOverlay.nameInput.fill(name);
  await gameOverlay.saveCopy.click();
}

async function newContext(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  return { context, page: await context.newPage() };
}

test.describe.configure({ mode: "serial" });

test.describe("saved overlay layouts", () => {
  test.setTimeout(120_000);
  let original: ReturnType<typeof settings.read>;

  test.beforeAll(() => { original = settings.read(); });
  test.beforeEach(() => settings.setActiveLayout(layoutOf([placement("delta", 0, 0)])));
  test.afterEach(() => settings.write(original));

  test("E1 save Race, edit, save Practice, then use Race: the active layout equals Race", async ({ page, request }) => {
    const race3 = layoutOf([placement("delta", 0, 0), placement("fuel", 10, 10), placement("relative", 20, 20)]);
    settings.setActiveLayout(race3);
    const gameOverlay = await openGameOverlay(page);
    const gameId = await gameOverlay.gameSelect.inputValue();
    await expect(gameOverlay.rows).toHaveCount(3);

    await saveCopyAs(gameOverlay, "Race");
    await expect(gameOverlay.shownLayout).toHaveText("Race");

    await gameOverlay.select("Fuel").click();
    await gameOverlay.removeWidget("Fuel").click();
    await saveCopyAs(gameOverlay, "Practice");
    await expect(gameOverlay.shownLayout).toHaveText("Practice");
    await expect(gameOverlay.rows).toHaveCount(2);
    await expect(gameOverlay.unsaved).toBeHidden();
    expect((await listPresets(request, gameId)).map((preset) => preset.name)).toEqual(["Practice", "Race", "Test layout"]);

    await gameOverlay.layoutSelect.selectOption({ label: "Race" });
    await expect(gameOverlay.rows).toHaveCount(3);
    await gameOverlay.useFor.click();
    await expect(gameOverlay.shownLayout).toHaveText("Race · Active");
    expect((await getActiveLayout(request, gameId)).layout).toEqual(race3);
  });

  test("E2 a layout saved for one game is absent for another game", async ({ page, request }) => {
    const gameOverlay = await openGameOverlay(page);
    const gameA = await gameOverlay.gameSelect.inputValue();
    const gameIds = await gameOverlay.gameSelect.locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
    const gameB = gameIds.find((gameId) => gameId !== gameA)!;

    await saveCopyAs(gameOverlay, "Race");
    await expect(gameOverlay.savedLayout("Race")).toHaveCount(1);

    await gameOverlay.gameSelect.selectOption(gameB);
    await expect(gameOverlay.shownLayout).toHaveText("Race starter · Active");
    await expect(gameOverlay.savedLayout("Race")).toHaveCount(0);
    expect(await listPresets(request, gameB)).toEqual([]);

    await gameOverlay.gameSelect.selectOption(gameA);
    await expect(gameOverlay.savedLayout("Race")).toHaveCount(1);
  });

  test("E3 duplicate name shows an error and leaves storage unchanged", async ({ page, request }) => {
    const gameOverlay = await openGameOverlay(page);
    const gameId = await gameOverlay.gameSelect.inputValue();
    const before = await listPresets(request, gameId);

    await gameOverlay.unitSelect.selectOption("imperial");
    await expect(gameOverlay.unsaved).toBeVisible();
    await saveCopyAs(gameOverlay, "test layout");
    await expect(gameOverlay.controls.getByRole("alert")).toHaveText("A layout with this name already exists for this game.");
    await expect(gameOverlay.unsaved).toBeVisible();
    expect(await listPresets(request, gameId)).toEqual(before);
  });

  test("E4 the Practice starter has only available widgets that fit the screen and cannot be deleted", async ({ page, request }) => {
    const gameOverlay = await openGameOverlay(page);
    const gameId = await gameOverlay.gameSelect.inputValue();
    await gameOverlay.layoutSelect.selectOption({ label: "Practice starter" });
    await expect(gameOverlay.remove).toHaveCount(0);
    await gameOverlay.useFor.click();
    await expect(gameOverlay.shownLayout).toHaveText("Practice starter · Active");

    const stored = (await getActiveLayout(request, gameId)).layout.placements;
    await expect(gameOverlay.rows).toHaveCount(stored.length);
    expect(stored.map((entry) => entry.widget)).toContain("menu");
    expect(new Set(stored.map((entry) => entry.id)).size).toBe(stored.length);
    for (const entry of stored) {
      expect(PRACTICE_WIDGETS, `${entry.widget} belongs to the Practice starter`).toContain(entry.widget);
      expect(entry.x).toBeGreaterThanOrEqual(0);
      expect(entry.y).toBeGreaterThanOrEqual(0);
      expect(entry.x + entry.width).toBeLessThanOrEqual(1920);
      expect(entry.y + entry.height).toBeLessThanOrEqual(1080);
    }
    for (const [index, a] of stored.entries()) {
      for (const b of stored.slice(index + 1)) {
        const overlaps = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        expect(overlaps, `${a.widget} and ${b.widget} do not overlap`).toBe(false);
      }
    }
  });

  test("E6 the Race starter shows each game's own layout scaled to the primary monitor", async ({ page, request }) => {
    const games = ["f1-2025", "ac-evo"];
    settings.write({ overlayActiveLayouts: Object.fromEntries(games.map((gameId) => [gameId, "starter:practice"])) });
    const gameOverlay = await openGameOverlay(page);
    await page.route("**/api/overlays/host", (route) => route.fulfill({
      json: { ...HOST_STOPPED, monitors: [{ id: "primary", width: 2560, height: 1440, primary: true }] },
    }));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(gameOverlay.editor).toBeVisible({ timeout: 30_000 });

    const widgetsByGame: Record<string, string[]> = {};
    for (const gameId of games) {
      await gameOverlay.gameSelect.selectOption(gameId);
      await expect(gameOverlay.layoutSelect.getByRole("option", { name: /starter/ })).toHaveText(["Race starter", "Practice starter · Active"]);
      await gameOverlay.layoutSelect.selectOption({ label: "Race starter" });
      await gameOverlay.unitSelect.selectOption("imperial");
      await gameOverlay.saveLayout.click();
      await expect(gameOverlay.savedLayout("Race starter · Active")).toHaveCount(1);

      const stored = (await getActiveLayout(request, gameId)).layout.placements;
      widgetsByGame[gameId] = stored.map((entry) => entry.widget);
      const radar = stored.find((entry) => entry.widget === "radar")!;
      expect([radar.x + radar.width / 2, radar.y + radar.height / 2], `${gameId} radar is at the screen centre`).toEqual([1280, 720]);
      expect(Math.max(...stored.map((entry) => entry.y + entry.height)), `${gameId} reaches the bottom edge`).toBe(1440);
    }
    expect(widgetsByGame["f1-2025"]).toEqual(expect.arrayContaining(["nearby", "ers"]));
    expect(widgetsByGame["ac-evo"]).not.toContain("nearby");
  });

  test("E5 deleting a layout in one tab removes it from a second tab that shows it", async ({ page, browser, request }) => {
    const a = await openGameOverlay(page);
    const gameId = await a.gameSelect.inputValue();
    const created = await request.put("/api/overlays/presets/e2e-preset-delete", { headers: { "X-Game-Id": gameId }, data: { name: "Race", layout: layoutOf([placement("fuel", 0, 0)]) } });
    expect(created.status()).toBe(200);

    const other = await newContext(browser);
    try {
      const b = await openGameOverlay(other.page);
      await expect(a.savedLayout("Race")).toHaveCount(1, { timeout: 15_000 });
      await b.layoutSelect.selectOption({ label: "Race" });
      await expect(b.shownLayout).toHaveText("Race");

      await a.layoutSelect.selectOption({ label: "Race" });
      await a.remove.click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
      await expect(a.shownLayout).toHaveText("Test layout · Active");
      await expect(a.savedLayout("Race")).toHaveCount(0);

      await expect(b.shownLayout).toHaveText("Test layout · Active", { timeout: 15_000 });
      expect((await listPresets(request, gameId)).map((preset) => preset.name)).toEqual(["Test layout"]);
    } finally {
      await other.context.close();
    }
  });
});
