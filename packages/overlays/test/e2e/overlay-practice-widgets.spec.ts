import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

import { RECORDING_BY_GAME } from "@raceiq/e2e-support/support/seeded/recordings";

import { DISPLAYED_GAME, getDisplayedLayout, openGameOverlay, overlaySettings } from "./support/overlay-settings";

/**
 * Practice overlays E1-E5 (docs/plans/practice-overlays-ui-plan.md, "End-to-end").
 * Real backend replaying committed recordings plus the real layout API. E1/E3/E4 read
 * `frame.context.inputMarkers` and `frame.context.pit` produced by the server pipeline.
 */

const settings = overlaySettings(runtime.seeded.dataDir);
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
  let original: ReturnType<typeof settings.read>;

  test.beforeAll(() => { original = settings.read(); });
  test.afterEach(() => settings.write(original));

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
  test("E2 editor reference select saves the reference with the layout", async ({ page, request }) => {
    settings.setActiveLayout({ version: 1, unit: "metric", placements: [placement("brakepoints", { reference: "last" })] });
    const { editor } = await openGameOverlay(page);
    await expect(editor.getByRole("button", { name: "Add widget" })).toHaveCount(0);
    const brakeBox = editor.getByRole("group", { name: "Layout preview", exact: true }).getByRole("button", { name: "Brake points", exact: true });
    await brakeBox.click();
    const reference = editor.getByRole("combobox", { name: "Reference: Brake points" });
    await expect(reference).toHaveValue("last");
    await reference.selectOption({ label: "All-time best" });
    await editor.getByRole("button", { name: "Save layout", exact: true }).click();
    await expect(editor.getByText("Unsaved changes")).toBeHidden();

    const stored = await getDisplayedLayout(request);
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
  for (const widget of ["brakepoints", "throttlepoints"] as const) {
    test(`E6 F1 25 replay without marker support: ${widget} shows unsupported and no values`, async ({ browser, request }) => {
      const { context, page } = await openWidget(browser, `widget=${widget}`);
      try {
        await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
        const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["f1-2025"]}?${LONG_REPLAY_QUERY}&inputMarkers=unsupported`, { timeout: 120_000 });
        await expect(page.getByRole("status")).toHaveText(UNSUPPORTED, { timeout: 30_000 });
        expect(((await page.locator("#root").innerText()).match(/\d/g) ?? []).length).toBe(0);
        expect((await replay).ok()).toBe(true);
      } finally {
        await context.close();
      }
    });
  }

  // E4 (PW4, UB3): the pit estimate shows fuel and tire laps; pit-in and the limiter appear only once a stop is needed before the finish.
  test("E4 F1 25 replay: pit estimate shows fuel and tire laps", async ({ browser, request }) => {
    const { context, page } = await openWidget(browser, "widget=pit");
    try {
      await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["f1-2025"]}?${SHORT_REPLAY_QUERY}`, { timeout: 60_000 });
      const live = { timeout: 20_000, useInnerText: true };
      await expect(page.locator("#root")).toContainText(/Pit estimate[\s\S]*Fuel laps\s+\d+\.\d\s*laps[\s\S]*Tire laps\s+\d+\.\d\s*laps/i, live);
      expect((await replay).ok()).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("pit window widget shows the live dashboard pit window card", async ({ browser, request }) => {
    const { context, page } = await openWidget(browser, "widget=pitwindow");
    try {
      await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["f1-2025"]}?${SHORT_REPLAY_QUERY}`, { timeout: 60_000 });
      const live = { timeout: 20_000, useInnerText: true };
      await expect(page.getByTestId("pit-countdown-panel")).toBeVisible(live);
      await expect(page.getByTestId("pit-countdown-panel")).toContainText(/Pit Window|Race status/i, live);
      expect((await replay).ok()).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("race widget shows the live dashboard race card", async ({ browser, request }) => {
    const { context, page } = await openWidget(browser, "widget=race");
    try {
      await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["f1-2025"]}?${SHORT_REPLAY_QUERY}`, { timeout: 60_000 });
      const live = { timeout: 20_000, useInnerText: true };
      await expect(page.locator("#root")).toContainText(/Race[\s\S]*Position\s+P\d+[\s\S]*Lap\s+\d+/i, live);
      expect((await replay).ok()).toBe(true);
    } finally {
      await context.close();
    }
  });

  // E5 (PW5): wrong reference value, or a reference on a non-marker widget, is rejected.
  test("E5 invalid reference is rejected with 400 invalid-preset", async ({ request }) => {
    settings.setActiveLayout({ version: 1, unit: "metric", placements: [] });
    const save = (id: string, entry: Record<string, unknown>) => request.put(`/api/overlays/presets/${id}`, {
      headers: { "X-Game-Id": DISPLAYED_GAME },
      data: { name: id, layout: { version: 1, unit: "metric", placements: [entry] } },
    });
    const accepted = await save("e2e-reference", placement("brakepoints", { reference: "session-best" }));
    expect(accepted.status()).toBe(200);
    expect(await accepted.json()).toMatchObject({ layout: { placements: [{ reference: "session-best" }] } });

    for (const bad of [placement("throttlepoints", { reference: "fastest" }), placement("delta", { reference: "last" })]) {
      const response = await save("e2e-invalid-reference", bad);
      expect(response.status()).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid-preset" });
    }
  });
});
