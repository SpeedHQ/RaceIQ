import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

import { RECORDING_BY_GAME } from "@raceiq/e2e-support/support/seeded/recordings";

/**
 * Practice overlays E1-E4 and E6, E5 lives in test/integration/layout-routes.test.ts (docs/plans/practice-overlays-ui-plan.md, "End-to-end").
 * Real backend replaying committed recordings plus the real layout API. E1/E3/E4 read
 * `frame.context.inputMarkers` and `frame.context.pit` produced by the server pipeline.
 */

const SETTINGS_PATH = resolve(runtime.seeded.dataDir, "settings.json");
// Widgets render nothing until a frame arrives and `Telemetry is stale` once frames stop: both are non-live.
function notLive(page: Page) {
  return page.locator("#root:empty").or(page.getByRole("status").filter({ hasText: /^Telemetry is stale$/ }));
}
const UNSUPPORTED = "Unavailable for this game.";
// The route caps published frames at 600 but feeds every recorded frame to the trackers.
const LONG_REPLAY_QUERY = "packets=600&intervalMs=4";
const LAST_CORNER = /Last corner\s+(\d+) m (?:earlier|later)/i;
// Laps 2 and 3 of the F1 25 recording brake within about 25 m of each other at every corner.
const MAX_PLAUSIBLE_DELTA = 40;
const SHORT_REPLAY_QUERY = "packets=400&intervalMs=40";
const CARD_REPLAY_QUERY = "packets=200&intervalMs=40";

function readSettings(): Record<string, unknown> {
  return JSON.parse(readFileSync(SETTINGS_PATH, "utf-8")) as Record<string, unknown>;
}

function setStoredLayout(layout: unknown): void {
  const settings = readSettings();
  if (layout === undefined) delete settings.overlayLayout;
  else settings.overlayLayout = layout;
  writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2));
}

async function openWidget(browser: Browser, query: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await page.goto(`/overlay?${query}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("html.overlay-source")).toBeAttached({ timeout: 60_000 });
  return { context, page };
}

function placement(widget: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: `e2e-${widget}`, widget, enabled: true, monitor: null, x: 0, y: 0, width: 420, height: 160, opacity: 1, ...extra };
}

test.describe.configure({ mode: "serial" });

test.describe("practice overlay widgets", () => {
  test.setTimeout(180_000);
  let original: unknown;

  test.beforeAll(() => {
    original = readSettings().overlayLayout;
  });
  test.afterEach(() => {
    setStoredLayout(original);
  });

  // E1 (PW1, UB1): countdown before a braking zone of the previous lap and a result tag after it.
  test("E1 F1 25 replay: brake points shows a countdown, reference label and result tag", async ({ browser, request }) => {
    const { context, page } = await openWidget(browser, "widget=brakepoints&reference=last");
    try {
      const root = page.locator("#root");
      await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["f1-2025"]}?${LONG_REPLAY_QUERY}`, { timeout: 120_000 });
      const live = { timeout: 90_000, useInnerText: true };
      // Titles are uppercased by CSS, and innerText reports the rendered case.
      await expect(root).toContainText(/Brake points[\s\S]*Last lap/i, live);
      await expect(root).toContainText(/Brake in\s+\d+ m|Next braking point in \d+ m/i, live);
      await expect(root).toContainText(LAST_CORNER, live);
      const [, meters] = LAST_CORNER.exec(await root.innerText()) ?? [];
      expect(Number(meters)).toBeLessThanOrEqual(MAX_PLAUSIBLE_DELTA);
      expect((await replay).ok()).toBe(true);
    } finally {
      await context.close();
    }
  });

  // E2 (PW2, UB2): the editor's reference select saves through the real layout API.
  test("E2 editor reference select saves the reference through PUT /api/overlays/layout", async ({ page, request }) => {
    setStoredLayout({ version: 1, unit: "metric", placements: [placement("brakepoints", { reference: "last" })] });
    await page.route("**/api/overlays/host", (route) => route.fulfill({ json: { state: "stopped", editing: false, monitors: [], hideHotkey: "Alt+1", hideHotkeyRegistered: true, talkKey: null, talkKeyRegistered: null } }));
    await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
    const editor = page.locator("section").filter({ has: page.getByRole("heading", { name: "Overlay layout", exact: true }) });
    await expect(editor).toBeVisible({ timeout: 30_000 });
    await expect(editor.getByText("Loading overlay layout…")).toBeHidden({ timeout: 15_000 });

    await expect(editor.getByRole("button", { name: "Add widget" })).toHaveCount(0);
    const brakeBox = editor.getByRole("group", { name: "Layout preview", exact: true }).getByRole("button", { name: "Brake points", exact: true });
    await brakeBox.click();
    const reference = editor.getByRole("combobox", { name: "Reference: Brake points" });
    await expect(reference).toHaveValue("last");
    await reference.selectOption({ label: "All-time best" });
    await editor.getByRole("button", { name: "Save layout", exact: true }).click();
    await expect(editor.getByText("Unsaved changes")).toBeHidden();

    const stored = (await (await request.get("/api/overlays/layout")).json()) as { placements: Record<string, unknown>[] };
    expect(stored.placements).toHaveLength(1);
    expect(stored.placements[0]).toMatchObject({ widget: "brakepoints", reference: "all-time-best" });

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(brakeBox).toBeVisible({ timeout: 30_000 });
    await brakeBox.click();
    await expect(page.getByRole("combobox", { name: "Reference: Brake points" })).toHaveValue("all-time-best", { timeout: 30_000 });
  });

  // E3 (PW3): a replay too short to complete a reference lap must not invent markers.
  test("E3 FM 2023 replay without a completed lap: throttle pickup shows no fabricated values", async ({ browser, request }) => {
    const { context, page } = await openWidget(browser, "widget=throttlepoints");
    try {
      await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["fm-2023"]}?${SHORT_REPLAY_QUERY}`, { timeout: 60_000 });
      await expect(page.getByRole("status")).not.toHaveText(UNSUPPORTED, { timeout: 5_000 });
      expect(((await page.locator("#root").innerText()).match(/\d/g) ?? []).length).toBe(0);
      expect((await replay).ok()).toBe(true);
    } finally {
      await context.close();
    }
  });

  // E6 (PW3): `available: false` from the server renders unsupported on both marker widgets. No registered
  // game lacks brake, throttle or lap distance, so the replay route switches marker support off.
  test("E6 F1 25 replay without marker support: brakepoints and throttlepoints show unsupported and no values", async ({ browser, request }) => {
    const opened: { context: BrowserContext; page: Page }[] = [];
    try {
      for (const widget of ["brakepoints", "throttlepoints"]) opened.push(await openWidget(browser, `widget=${widget}`));
      for (const { page } of opened) await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["f1-2025"]}?${LONG_REPLAY_QUERY}&inputMarkers=unsupported`, { timeout: 120_000 });
      await Promise.all(
        opened.map(async ({ page }) => {
          await expect(page.getByRole("status")).toHaveText(UNSUPPORTED, { timeout: 30_000 });
          expect(((await page.locator("#root").innerText()).match(/\d/g) ?? []).length).toBe(0);
        }),
      );
      expect((await replay).ok()).toBe(true);
    } finally {
      await Promise.all(opened.map(({ context }) => context.close()));
    }
  });

  // E4 (PW4, UB3): the pit estimate shows fuel and tire laps; pit-in and the limiter appear only once a stop is needed before the finish.
  test("E4 F1 25 replay: pit estimate, pit window and race widgets show their live cards", async ({ browser, request }) => {
    const opened: { context: BrowserContext; page: Page }[] = [];
    const open = async (widget: string): Promise<Page> => {
      const entry = await openWidget(browser, `widget=${widget}`);
      opened.push(entry);
      return entry.page;
    };
    try {
      const pit = await open("pit");
      const pitWindow = await open("pitwindow");
      const race = await open("race");
      for (const { page } of opened) await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["f1-2025"]}?${CARD_REPLAY_QUERY}`, { timeout: 60_000 });
      const live = { timeout: 20_000, useInnerText: true };
      const panel = pitWindow.getByTestId("pit-countdown-panel");
      await Promise.all([
        expect(pit.locator("#root")).toContainText(/Pit estimate[\s\S]*Fuel laps\s+\d+\.\d\s*laps[\s\S]*Tire laps\s+\d+\.\d\s*laps/i, live),
        expect(panel)
          .toBeVisible(live)
          .then(() => expect(panel).toContainText(/Pit Window|Race status/i, live)),
        expect(race.locator("#root")).toContainText(/Race[\s\S]*Position\s+P\d+[\s\S]*Lap\s+\d+/i, live),
      ]);
      expect((await replay).ok()).toBe(true);
    } finally {
      await Promise.all(opened.map(({ context }) => context.close()));
    }
  });
});
