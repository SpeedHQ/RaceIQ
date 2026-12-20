import { expect, test, type Page } from "@playwright/test";

import { RECORDING_BY_GAME } from "@raceiq/e2e-support/support/seeded/recordings";

/**
 * Segment carousel IA3/IA4 (docs/plans/segment-carousel-contract.md). Real backend replaying committed
 * recordings; `context.segments` is produced by the server pipeline.
 */

// Widgets render nothing until a frame arrives and `Telemetry is stale` once frames stop: both are non-live.
function notLive(page: Page) {
  return page.locator("#root:empty").or(page.getByRole("status").filter({ hasText: /^Telemetry is stale$/ }));
}
const UNSUPPORTED = "Unavailable for this game.";
const REPLAY_QUERY = "packets=600&intervalMs=4";
const TONE_BY_SIGN = /^(faster|slower|even|none)$/;
// Every seeded game recording now has curated segments; this AC Evo capture has no resolved track.
const UNCURATED_RECORDING = "ac-evo-unknown-track-session17";
const UNCURATED_REPLAY_QUERY = "packets=600&intervalMs=20";

async function expectActiveCardRightmost(page: Page): Promise<void> {
  const carousel = page.getByTestId("segments-carousel");
  const active = carousel.locator('[data-testid="segment-card"][data-state="active"]');
  await expect(active).toHaveCount(1, { timeout: 90_000 });
  await expect(active).toHaveAttribute("data-offset", "0");
  await expect.poll(async () => {
    const [box, area] = await Promise.all([active.boundingBox(), carousel.boundingBox()]);
    return box && area ? Math.abs(box.x + box.width - (area.x + area.width)) : Number.POSITIVE_INFINITY;
  }).toBeLessThanOrEqual(2);
  expect(await carousel.locator('[data-testid="segment-card"]').count()).toBeGreaterThanOrEqual(2);
}

test.describe.configure({ mode: "serial" });

test.describe("segment carousel overlay widget", () => {
  test.setTimeout(180_000);

  test("IA3 F1 25 replay: active segment card sits in the rightmost slot and its delta tone matches the sign", async ({ browser, request }) => {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const page = await context.newPage();
    try {
      await page.goto("/overlay?widget=segments", { waitUntil: "domcontentloaded" });
      await expect(page.locator("html.overlay-source")).toBeAttached({ timeout: 60_000 });
      await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${RECORDING_BY_GAME["f1-2025"]}?${REPLAY_QUERY}`, { timeout: 120_000 });
      await expectActiveCardRightmost(page);

      const cards = page.locator('[data-testid="segment-card"]');
      for (let i = 0; i < (await cards.count()); i += 1) {
        const card = cards.nth(i);
        const tone = (await card.getAttribute("data-tone")) ?? "";
        expect(tone).toMatch(TONE_BY_SIGN);
        const delta = (await card.locator(":scope > div > div").nth(2).innerText()).trim();
        if (tone === "faster") expect(delta.startsWith("\u2212")).toBe(true);
        if (tone === "slower") expect(delta.startsWith("+")).toBe(true);
        if (tone === "none") expect(delta).toBe("\u2013");
      }
      expect((await replay).ok()).toBe(true);
    } finally {
      await context.close();
    }
  });

  test("IA4 replay without curated segments: segments widget shows unsupported", async ({ browser, request }) => {
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const page = await context.newPage();
    try {
      await page.goto("/overlay?widget=segments", { waitUntil: "domcontentloaded" });
      await expect(page.locator("html.overlay-source")).toBeAttached({ timeout: 60_000 });
      await expect(notLive(page)).toBeAttached({ timeout: 30_000 });
      const replay = request.post(`/api/dev/replay/${UNCURATED_RECORDING}?${UNCURATED_REPLAY_QUERY}`, { timeout: 120_000 });
      await expect(page.getByRole("status")).toHaveText(UNSUPPORTED, { timeout: 30_000 });
      await expect(page.getByTestId("segment-card")).toHaveCount(0);
      expect((await replay).ok()).toBe(true);
    } finally {
      await context.close();
    }
  });
});
