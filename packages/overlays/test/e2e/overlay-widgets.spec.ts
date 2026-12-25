import { expect, test, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { RECORDING_BY_GAME } from "@raceiq/e2e-support/support/seeded/recordings";

/**
 * Game overlays S1-S2 (docs/plans/game-overlays-ui-plan.md, "End-to-end scenarios").
 * Real backend replaying committed recordings; each widget is its own `/overlay?widget=<id>` page.
 * Widgets expose no test ids, so assertions use the rendered copy (packages/client-platform/messages/en.json,
 * `overlays_*` / `streaming_*`) and the `region`/`img` roles the widgets already set.
 */

type WidgetId = "relative" | "delta" | "sectors" | "session" | "fuel" | "tires" | "flags" | "trackmap";

// Widgets render nothing until a frame arrives and `Telemetry is stale` once frames stop: both are non-live.
function notLive(page: Page) {
  return page.locator("#root:empty").or(page.getByRole("status").filter({ hasText: /^Telemetry is stale$/ }));
}
const TRANSPARENT = new Set(["rgba(0, 0, 0, 0)", "transparent"]);
const UNSUPPORTED = "Unavailable for this game.";
const STALE = "Telemetry is stale";
// 400 packets at 40 ms keeps the stream live for about 16 s; frames older than 2 s read as stale.
const REPLAY_QUERY = "packets=400&intervalMs=40";
// The trend window needs 10 s of session time; 600 packets is the replay route maximum.
const TREND_REPLAY_QUERY = "packets=600&intervalMs=35";
const TREND_MARKER = /^(Gaining|Losing)( \d+\.\d s\/lap)?$|^Gap steady$/;

async function expectTrendMarkerDuringReplay(browser: Browser, request: APIRequestContext, game: "f1-2025"): Promise<void> {
  await withPages(browser, ["relative"], async (pages) => {
    await expect(notLive(pages.relative)).toBeAttached({ timeout: 30_000 });
    const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME[game]}?${TREND_REPLAY_QUERY}`, { timeout: 60_000 });
    await expect(pages.relative.getByRole("img", { name: TREND_MARKER }).first()).toBeVisible({ timeout: 25_000 });
    await expectReplayDone(await replay, RECORDING_BY_GAME[game]);
  });
}

/** One browser context per page: a single context's six-connection limit stalls the eighth tab. */
async function openWidget(browser: Browser, widget: WidgetId): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
  const page = await context.newPage();
  await page.goto(`/overlay?widget=${widget}`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("html.overlay-source")).toBeAttached({ timeout: 60_000 });
  return { context, page };
}

async function expectTransparentBackground(page: Page): Promise<void> {
  const backgrounds = await page.evaluate(() => [document.documentElement, document.body, document.getElementById("root")].map((element) => (element ? getComputedStyle(element).backgroundColor : "rgba(0, 0, 0, 0)")));
  for (const color of backgrounds) expect(TRANSPARENT.has(color), `page background ${color}`).toBe(true);
}

async function expectReplayDone(response: APIResponse, recordingName: string): Promise<void> {
  expect(response.ok(), `${recordingName} replay response`).toBe(true);
  expect(await response.json()).toMatchObject({ ok: true, recordingName });
}

function body(page: Page): Locator {
  return page.locator("#root");
}

async function bodyText(page: Page): Promise<string> {
  return (await body(page).innerText()).replace(/\s+/g, " ").trim();
}

async function withPages<T>(browser: Browser, widgets: readonly WidgetId[], run: (pages: Record<WidgetId, Page>) => Promise<T>): Promise<T> {
  const opened = new Map<WidgetId, { context: BrowserContext; page: Page }>();
  try {
    for (const widget of widgets) opened.set(widget, await openWidget(browser, widget));
    const pages = Object.fromEntries([...opened].map(([widget, entry]) => [widget, entry.page])) as Record<WidgetId, Page>;
    return await run(pages);
  } finally {
    await Promise.all([...opened.values()].map((entry) => entry.context.close()));
  }
}

// The replay drives the server's single pipeline, so scenarios never overlap.
test.describe.configure({ mode: "serial" });

test.describe("game overlay widgets", () => {
  test.setTimeout(180_000);

  // S1. Games whose replay fixture reports the widget's semantics reach `live` with replayed values.
  test("S1 F1 25 replay: relative, session, fuel, tires, flags and track map are live on a transparent page", async ({ browser, request }) => {
    await withPages(browser, ["relative", "session", "fuel", "tires", "flags", "trackmap"], async (pages) => {
      for (const page of Object.values(pages)) await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["f1-2025"]}?${REPLAY_QUERY}`, { timeout: 60_000 });
      const live = { timeout: 20_000, useInnerText: true };
      await Promise.all([
        expect(body(pages.relative)).toContainText(/Relative\s+\d+\s+Player\s+[+-]\d+\.\d{3}s/i, live),
        expect(body(pages.session)).toContainText(/Session\s+race\s+Time left\s+\d+:\d{2}:\d{2}\s+Lap\s+\d+ \/ 5/i, live),
        expect(body(pages.fuel)).toContainText(/\d+\.\d\s+%[\s\S]*Capacity\s+110\.0 L/i, live),
        expect(pages.tires.getByRole("group", { name: "FL", exact: true })).toContainText(/Surface\s*\d+°\s*Core\s*\d+°/i, live),
        expect(body(pages.tires)).toContainText(/\d+ kPa/, live),
        expect(body(pages.flags)).toContainText("No flag", live),
        expect(pages.trackmap.locator("canvas")).toBeVisible(live),
      ]);
      for (const page of Object.values(pages)) {
        await expect(page.getByRole("status")).toHaveCount(0);
        await expectTransparentBackground(page);
      }
      await expectReplayDone(await replay, RECORDING_BY_GAME["f1-2025"]);
    });
  });

  test("S1 AC Evo replay: session, fuel and sectors are live; session clock advances", async ({ browser, request }) => {
    await withPages(browser, ["session", "fuel", "sectors"], async (pages) => {
      for (const page of Object.values(pages)) await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["ac-evo"]}?${REPLAY_QUERY}`, { timeout: 60_000 });
      const live = { timeout: 20_000, useInnerText: true };
      await Promise.all([
        expect(body(pages.fuel)).toContainText(/Capacity\s+117\.0 L/i, live),
        expect(body(pages.sectors)).toContainText(/S1[\s\S]*S2[\s\S]*S3/i, live),
        expect(body(pages.session)).toContainText(/Session\s+practice/i, live),
      ]);
      const clocks = new Set<string>();
      await expect
        .poll(async () => {
          const match = /Time left (\d+:\d{2})/i.exec(await bodyText(pages.session));
          if (match) clocks.add(match[1]!);
          return clocks.size;
        }, { timeout: 15_000, intervals: [100, 200, 300] })
        .toBeGreaterThan(1);
      for (const page of Object.values(pages)) {
        await expect(page.getByRole("status")).toHaveCount(0);
        await expectTransparentBackground(page);
      }
      await expectReplayDone(await replay, RECORDING_BY_GAME["ac-evo"]);
    });
  });

  test("S1 iRacing replay: delta shows the native best lap and sectors are live", async ({ browser, request }) => {
    await withPages(browser, ["delta", "sectors"], async (pages) => {
      for (const page of Object.values(pages)) await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME.iracing}?${REPLAY_QUERY}`, { timeout: 60_000 });
      const live = { timeout: 20_000, useInnerText: true };
      await Promise.all([
        expect(body(pages.delta)).toContainText(/Best lap\s+1:46\.668\s+[+-]\d+\.\d{3}/i, live),
        expect(body(pages.sectors)).toContainText(/S1[\s\S]*S2[\s\S]*S3[\s\S]*Current lap\s+\d+:\d{2}\.\d{3}[\s\S]*Best\s+1:46\.668/i, live),
      ]);
      for (const page of Object.values(pages)) {
        await expect(page.getByRole("status")).toHaveCount(0);
        await expectTransparentBackground(page);
      }
      await expectReplayDone(await replay, RECORDING_BY_GAME.iracing);
    });
  });

  // S2. Forza reports no competitor timing, session clock or flags: the widgets say so instead of
  // showing zeros. Order is waiting (no frame yet) -> unsupported (frames flowing) -> stale (replay over).
  test("S2 FM 2023 replay: relative, session and flags are unsupported with no numeric value, then stale", async ({ browser, request }) => {
    await withPages(browser, ["relative", "session", "flags"], async (pages) => {
      const widgets = Object.values(pages);
      for (const page of widgets) {
        await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
        expect(await bodyText(page)).not.toMatch(/\d/);
      }
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["fm-2023"]}?${REPLAY_QUERY}`, { timeout: 60_000 });
      for (const page of widgets) {
        await expect(page.getByRole("status")).toHaveText(UNSUPPORTED, { timeout: 20_000 });
        expect(await bodyText(page)).toBe(UNSUPPORTED);
        await expectTransparentBackground(page);
      }
      // Still unsupported, never a number, while frames keep arriving.
      await widgets[0]!.waitForTimeout(1_500);
      for (const page of widgets) expect(await bodyText(page)).toBe(UNSUPPORTED);

      await expectReplayDone(await replay, RECORDING_BY_GAME["fm-2023"]);
      for (const page of widgets) {
        await expect(page.getByRole("status")).toHaveText(STALE, { timeout: 10_000 });
        expect(await bodyText(page)).toBe(STALE);
      }
    });
  });

  // Gap trend (docs/plans/gap-trend-ui-plan.md E1-E3). Markers need a 10 s sample window, so the replay must run past it.
  test("E1 F1 25 replay: relative shows a labelled gap trend marker on a neighbour row", async ({ browser, request }) => {
    await expectTrendMarkerDuringReplay(browser, request, "f1-2025");
  });

  // The committed AC Evo recording has no opponents (one position row, neighbour gaps always 0), so there is no gap to trend.
  test("E2 AC Evo replay without opponents: relative shows no gap trend marker", async ({ browser, request }) => {
    await withPages(browser, ["relative"], async (pages) => {
      await expect(notLive(pages.relative)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["ac-evo"]}?${TREND_REPLAY_QUERY}`, { timeout: 60_000 });
      await expectReplayDone(await replay, RECORDING_BY_GAME["ac-evo"]);
      await expect(pages.relative.getByRole("img", { name: TREND_MARKER })).toHaveCount(0);
      await expect(body(pages.relative)).not.toContainText(/Ahead|Behind/i);
    });
  });

  test("E3 FM 2023 replay: relative shows no gap trend marker and its text is unchanged", async ({ browser, request }) => {
    await withPages(browser, ["relative"], async (pages) => {
      await expect(notLive(pages.relative)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["fm-2023"]}?${REPLAY_QUERY}`, { timeout: 60_000 });
      await expect(pages.relative.getByRole("status")).toHaveText(UNSUPPORTED, { timeout: 20_000 });
      await pages.relative.waitForTimeout(12_000);
      await expect(pages.relative.getByRole("img", { name: TREND_MARKER })).toHaveCount(0);
      expect(await bodyText(pages.relative)).toBe(UNSUPPORTED);
      await expectReplayDone(await replay, RECORDING_BY_GAME["fm-2023"]);
    });
  });

  test("S2 ACC replay: relative is unsupported while the supported widget is live", async ({ browser, request }) => {
    await withPages(browser, ["relative", "session"], async (pages) => {
      await expect(notLive(pages.relative)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME.acc}?${REPLAY_QUERY}`, { timeout: 60_000 });
      await expect(pages.relative.getByRole("status")).toHaveText(UNSUPPORTED, { timeout: 20_000 });
      expect(await bodyText(pages.relative)).toBe(UNSUPPORTED);
      await expect(body(pages.session)).toContainText(/Session\s+practice\s+Time left\s+.+\s+Lap\s+\d+/i, { timeout: 20_000, useInnerText: true });
      await expectReplayDone(await replay, RECORDING_BY_GAME.acc);
      await expect(pages.relative.getByRole("status")).toHaveText(STALE, { timeout: 10_000 });
      await expect(pages.session.getByRole("status")).toHaveText(STALE, { timeout: 10_000 });
    });
  });
});
