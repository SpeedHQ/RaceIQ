import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

/**
 * Overlay layout presets E1-E5 (docs/plans/overlay-presets-ui-plan.md, "End-to-end").
 * Real backend + real client; only the desktop host status is mocked, as in overlay-layout.spec.ts.
 * Presets and the layout live in settings.json, which the server re-reads per request.
 */

const SETTINGS_PATH = resolve(runtime.seeded.dataDir, "settings.json");
const PRACTICE_WIDGETS = ["menu", "timing", "delta", "segments", "sectors", "laps", "pace", "inputs", "brakepoints", "throttlepoints", "trackmap", "tires"];

type StoredPlacement = { id: string; widget: string; x: number; y: number; width: number; height: number };
type StoredLayout = { version: 1; unit: "metric" | "imperial"; placements: Record<string, unknown>[] };
type StoredPreset = { id: string; gameId: string; name: string; layout: StoredLayout };

function readSettings(): Record<string, unknown> {
  return JSON.parse(readFileSync(SETTINGS_PATH, "utf-8")) as Record<string, unknown>;
}

function setSetting(key: "overlayLayout" | "overlayPresets", value: unknown): void {
  const settings = readSettings();
  if (value === undefined) delete settings[key];
  else settings[key] = value;
  writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2));
}

const HOST_STOPPED = { state: "stopped", editing: false, monitors: [], hideHotkey: "Alt+1", hideHotkeyRegistered: true, talkKey: null, talkKeyRegistered: null };

function layoutOf(widgets: string[]): StoredLayout {
  return {
    version: 1,
    unit: "metric",
    placements: widgets.map((widget, index) => ({ id: `e2e-${widget}-${index}`, widget, enabled: true, monitor: null, x: index * 10, y: index * 10, width: 420, height: 260, opacity: 1 })),
  };
}

async function getLayout(request: APIRequestContext): Promise<StoredLayout> {
  const response = await request.get("/api/overlays/layout");
  expect(response.ok(), "GET /api/overlays/layout").toBe(true);
  return (await response.json()) as StoredLayout;
}

async function listPresets(request: APIRequestContext, gameId: string): Promise<StoredPreset[]> {
  const response = await request.get("/api/overlays/presets", { headers: { "X-Game-Id": gameId } });
  expect(response.ok(), "GET /api/overlays/presets").toBe(true);
  return ((await response.json()) as { presets: StoredPreset[] }).presets;
}

async function openGameOverlay(page: Page) {
  await page.route("**/api/overlays/host", (route) => route.fulfill({ json: HOST_STOPPED }));
  await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
  const editor = page.locator("section").filter({ has: page.getByRole("heading", { name: "Overlay layout", exact: true }) });
  await expect(editor).toBeVisible({ timeout: 30_000 });
  await expect(editor.getByText("Loading overlay layout…")).toBeHidden({ timeout: 15_000 });
  const controls = page.getByRole("region", { name: "Layout presets" });
  await expect(controls).toBeVisible();
  await expect(controls.getByText("Loading presets…")).toBeHidden({ timeout: 15_000 });
  return {
    editor,
    controls,
    rows: editor.getByRole("listitem"),
    gameSelect: controls.getByLabel("Preset game", { exact: true }),
    presetSelect: controls.getByLabel("Preset", { exact: true }),
    load: controls.getByRole("button", { name: "Load", exact: true }),
    saveAs: controls.getByRole("button", { name: "Save as…", exact: true }),
    overwrite: controls.getByRole("button", { name: "Overwrite", exact: true }),
    remove: controls.getByRole("button", { name: "Delete", exact: true }),
    nameInput: controls.getByLabel("Preset name", { exact: true }),
    savePreset: controls.getByRole("button", { name: "Save preset", exact: true }),
    saveLayout: editor.getByRole("button", { name: "Save layout", exact: true }),
    select: (title: string) => editor.getByRole("button", { name: `Select: ${title}`, exact: true }),
    removeWidget: (title: string) => editor.getByRole("button", { name: `Remove: ${title}`, exact: true }),
    enabledSwitch: (title: string) => editor.getByRole("switch", { name: `Enabled: ${title}`, exact: true }),
  };
}

type GameOverlay = Awaited<ReturnType<typeof openGameOverlay>>;

async function saveAsPreset(gameOverlay: GameOverlay, name: string) {
  await gameOverlay.saveAs.click();
  await gameOverlay.nameInput.fill(name);
  await gameOverlay.savePreset.click();
}

async function newContext(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  return { context, page: await context.newPage() };
}

test.describe.configure({ mode: "serial" });

test.describe("overlay layout presets", () => {
  test.setTimeout(120_000);
  let originalLayout: unknown;
  let originalPresets: unknown;

  test.beforeAll(() => {
    const settings = readSettings();
    originalLayout = settings.overlayLayout;
    originalPresets = settings.overlayPresets;
  });
  test.beforeEach(() => {
    setSetting("overlayPresets", undefined);
    setSetting("overlayLayout", layoutOf(["delta"]));
  });
  test.afterEach(() => {
    setSetting("overlayPresets", originalPresets);
    setSetting("overlayLayout", originalLayout);
  });

  test("E1 save Race, edit, save Practice, load Race and save: the active layout equals Race", async ({ page, request }) => {
    const race3 = layoutOf(["delta", "fuel", "relative"]);
    setSetting("overlayLayout", race3);
    const gameOverlay = await openGameOverlay(page);
    const gameId = await gameOverlay.gameSelect.inputValue();
    await expect(gameOverlay.rows).toHaveCount(3);

    await saveAsPreset(gameOverlay, "Race");
    await expect(gameOverlay.presetSelect.locator("option", { hasText: /^Race$/ })).toHaveCount(1);

    await gameOverlay.select("Fuel").click();
    await gameOverlay.removeWidget("Fuel").click();
    await expect(gameOverlay.rows).toHaveCount(2);
    await saveAsPreset(gameOverlay, "Practice");
    await expect(gameOverlay.presetSelect.locator("option", { hasText: /^Practice$/ })).toHaveCount(1);
    expect((await listPresets(request, gameId)).map((preset) => preset.name).sort()).toEqual(["Practice", "Race"]);

    await gameOverlay.saveLayout.click();
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeHidden();
    await gameOverlay.select("Delta").click();
    await gameOverlay.removeWidget("Delta").click();
    await expect(gameOverlay.rows).toHaveCount(1);

    await gameOverlay.presetSelect.selectOption({ label: "Race" });
    await gameOverlay.load.click();
    const confirm = page.getByRole("dialog");
    await expect(confirm).toContainText("Replace unsaved changes?");
    await confirm.getByRole("button", { name: "Load", exact: true }).click();
    await expect(gameOverlay.rows).toHaveCount(3);

    await gameOverlay.saveLayout.click();
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeHidden();
    const race = (await listPresets(request, gameId)).find((preset) => preset.name === "Race");
    expect(await getLayout(request)).toEqual(race!.layout);
    expect(race!.layout).toEqual(race3);
  });

  test("E2 a preset saved for one game is absent for another game", async ({ page, request }) => {
    const gameOverlay = await openGameOverlay(page);
    const gameIds = await gameOverlay.gameSelect.locator("option").evaluateAll((options) => options.map((option) => (option as HTMLOptionElement).value));
    expect(gameIds.length, "seeded app registers several games").toBeGreaterThanOrEqual(2);
    const [gameA, gameB] = gameIds as [string, string];

    await gameOverlay.gameSelect.selectOption(gameA);
    await saveAsPreset(gameOverlay, "Race");
    await expect(gameOverlay.presetSelect.locator("option", { hasText: /^Race$/ })).toHaveCount(1);

    await gameOverlay.gameSelect.selectOption(gameB);
    await expect(gameOverlay.presetSelect.locator("option", { hasText: /^Race$/ })).toHaveCount(0);
    expect(await listPresets(request, gameB)).toEqual([]);

    await gameOverlay.gameSelect.selectOption(gameA);
    await expect(gameOverlay.presetSelect.locator("option", { hasText: /^Race$/ })).toHaveCount(1);
    expect((await listPresets(request, gameA)).map((preset) => preset.name)).toEqual(["Race"]);
  });

  test("E3 duplicate name shows an error and leaves storage unchanged", async ({ page, request }) => {
    const gameOverlay = await openGameOverlay(page);
    const gameId = await gameOverlay.gameSelect.inputValue();
    await saveAsPreset(gameOverlay, "Race");
    await expect(gameOverlay.presetSelect.locator("option", { hasText: /^Race$/ })).toHaveCount(1);
    const before = await listPresets(request, gameId);
    expect(before).toHaveLength(1);

    await gameOverlay.select("Delta").click();
    await gameOverlay.enabledSwitch("Delta").click();
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeVisible();
    await saveAsPreset(gameOverlay, "race");
    await expect(gameOverlay.controls.getByRole("alert")).toHaveText("A preset with this name already exists for this game.");
    expect(await listPresets(request, gameId)).toEqual(before);
  });

  test("E4 the Practice starter loads only available widgets that fit the screen", async ({ page, request }) => {
    const gameOverlay = await openGameOverlay(page);
    await gameOverlay.presetSelect.selectOption({ label: "Practice starter" });
    await gameOverlay.load.click();
    await expect(gameOverlay.rows.first()).toBeVisible();
    await gameOverlay.saveLayout.click();
    await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeHidden();

    const stored = (await getLayout(request)).placements as unknown as StoredPlacement[];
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
    await expect(gameOverlay.presetSelect.getByRole("option", { name: "Practice starter" })).toHaveCount(1);
    await gameOverlay.presetSelect.selectOption({ label: "Practice starter" });
    await expect(gameOverlay.overwrite).toHaveCount(0);
    await expect(gameOverlay.remove).toHaveCount(0);
  });

  test("E6 the Race starter loads each game's own layout scaled to the primary monitor", async ({ page, request }) => {
    const gameOverlay = await openGameOverlay(page);
    await page.route("**/api/overlays/host", (route) => route.fulfill({
      json: { ...HOST_STOPPED, monitors: [{ id: "primary", width: 2560, height: 1440, primary: true }] },
    }));
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(gameOverlay.controls).toBeVisible();

    const widgetsByGame: Record<string, string[]> = {};
    for (const gameId of ["f1-2025", "ac-evo"]) {
      await gameOverlay.gameSelect.selectOption(gameId);
      await expect(gameOverlay.presetSelect.getByRole("option", { name: /starter/ })).toHaveText(["Race starter", "Practice starter"]);
      await gameOverlay.presetSelect.selectOption({ label: "Race starter" });
      await gameOverlay.load.click();
      await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeVisible();
      await gameOverlay.saveLayout.click();
      await expect(gameOverlay.editor.getByText("Unsaved changes")).toBeHidden();

      const stored = (await getLayout(request)).placements as unknown as StoredPlacement[];
      widgetsByGame[gameId] = stored.map((entry) => entry.widget);
      const radar = stored.find((entry) => entry.widget === "radar")!;
      expect([radar.x + radar.width / 2, radar.y + radar.height / 2], `${gameId} radar is at the screen centre`).toEqual([1280, 720]);
      expect(Math.max(...stored.map((entry) => entry.y + entry.height)), `${gameId} reaches the bottom edge`).toBe(1440);
    }
    expect(widgetsByGame["f1-2025"]).toEqual(expect.arrayContaining(["nearby", "ers"]));
    expect(widgetsByGame["ac-evo"]).not.toContain("nearby");
  });

  test("E5 deleting a preset in one tab removes it from a second tab without reload", async ({ page, browser, request }) => {
    const a = await openGameOverlay(page);
    const gameId = await a.gameSelect.inputValue();
    const created = await request.put("/api/overlays/presets/e2e-preset-delete", { headers: { "X-Game-Id": gameId }, data: { name: "Race", layout: layoutOf(["delta"]) } });
    expect(created.status()).toBe(200);

    const other = await newContext(browser);
    try {
      const b = await openGameOverlay(other.page);
      await b.gameSelect.selectOption(gameId);
      await expect(b.presetSelect.locator("option", { hasText: /^Race$/ })).toHaveCount(1, { timeout: 15_000 });
      await expect(a.presetSelect.locator("option", { hasText: /^Race$/ })).toHaveCount(1, { timeout: 15_000 });

      await a.presetSelect.selectOption({ label: "Race" });
      await a.remove.click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
      await expect(a.presetSelect.locator("option", { hasText: /^Race$/ })).toHaveCount(0);

      await expect(b.presetSelect.locator("option", { hasText: /^Race$/ })).toHaveCount(0, { timeout: 15_000 });
      expect(await listPresets(request, gameId)).toEqual([]);
    } finally {
      await other.context.close();
    }
  });
});
