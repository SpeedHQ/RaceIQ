import { expect, test, type BrowserContext } from "@playwright/test";

import { RECORDING_BY_GAME } from "@raceiq/e2e-support/support/seeded/recordings";

const TRANSPARENT = "rgba(0, 0, 0, 0)";
const RECORDING = RECORDING_BY_GAME["f1-2025"];

/** Live packets reach the overlay widgets: the real backend replays a recording into the pages OBS and the game overlay show. */
test("a replayed F1 25 session is live in the relative, fuel and track map widgets on a transparent page", async ({ browser, request }) => {
  test.setTimeout(180_000);
  const contexts: BrowserContext[] = [];
  const openWidget = async (widget: string) => {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    contexts.push(context);
    const page = await context.newPage();
    await page.goto(`/overlay?widget=${widget}`, { waitUntil: "domcontentloaded" });
    // Widgets render nothing until a frame arrives and say so once frames stop.
    const waiting = page.locator("#root:empty").or(page.getByRole("status").filter({ hasText: /^Telemetry is stale$/ }));
    await expect(waiting).toBeAttached({ timeout: 60_000 });
    return page;
  };
  try {
    const relative = await openWidget("relative");
    const fuel = await openWidget("fuel");
    const trackMap = await openWidget("trackmap");
    const replay = request.post(`/api/dev/replay/${RECORDING}?packets=600&intervalMs=20`, { timeout: 60_000 });
    const live = { timeout: 20_000, useInnerText: true };
    await Promise.all([
      expect(relative.locator("#root")).toContainText(/Relative\s+\d+\s+Player\s+[+-]\d+\.\d{3}s/i, live),
      expect(fuel.locator("#root")).toContainText(/Fuel\s+\d+%[\s\S]*Per lap[\s\S]*Laps left/i, live),
      expect(trackMap.locator("canvas")).toBeVisible(live),
    ]);
    for (const page of [relative, fuel, trackMap]) {
      expect(await page.evaluate(() => [document.documentElement, document.body].map((element) => getComputedStyle(element).backgroundColor))).toEqual([TRANSPARENT, TRANSPARENT]);
    }
    expect((await replay).ok()).toBe(true);
  } finally {
    await Promise.all(contexts.map((context) => context.close()));
  }
});
