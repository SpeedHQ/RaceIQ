import { expect, test } from "@playwright/test";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers"

for (const resource of ["aligned", "semantic"] as const) {
  test(`Spectate defaults and shares ${resource} work across view switches`, async ({ page, request }) => {
    const pair = await getDistinctPair(request, "acc");
    const query = compareQuery(pair);
    const calls: string[] = [];
    const failed: string[] = [];
    let parts: string[] = [];
    let partsBeforeLeaving = 0;
    const matches = (url: string) => resource === "aligned"
      ? url.endsWith("/api/laps/aligned-telemetry")
      : /\/api\/laps\/\d+\/semantic-telemetry$/.test(url);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    page.on("request", (sent) => { if (/\/replay-parts\/\d+$/.test(new URL(sent.url()).pathname)) parts.push(sent.url()); });
    page.on("requestfailed", (req) => { if (matches(req.url())) failed.push(req.url()); });
    await page.route(resource === "aligned" ? "**/api/laps/aligned-telemetry" : "**/api/laps/*/semantic-telemetry", async (route) => {
      calls.push(`${route.request().url()} ${route.request().headers().accept}`);
      const response = await route.fetch();
      await pending;
      await route.fulfill({ response });
    });
    try {
      await page.goto(`/acc/compare?${query}`, { waitUntil: "domcontentloaded" });
      await expect(page.locator("#compare-tab-spectate")).toHaveAttribute("aria-selected", "true");
      await expect.poll(() => calls.length).toBe(resource === "aligned" ? 1 : 2);
      await page.locator("#compare-tab-compare").click();
      await expect(page.locator("#compare-tab-compare")).toHaveAttribute("aria-selected", "true");
      await expect(page).toHaveURL(/view=compare/);
      if (resource === "aligned") await expect(page.locator("#compare-body-compare")).not.toBeVisible();
      // Detach every observer, then return while the original responses are pending.
      await page.locator('a[href="/acc/sessions"]').first().click();
      await expect(page).toHaveURL(/\/acc\/sessions/);
      partsBeforeLeaving = parts.length;
      parts = [];
      await page.goBack();
      await expect(page.locator("#compare-tab-compare")).toHaveAttribute("aria-selected", "true");
      release();
      await expect(page.locator("#compare-body-compare")).toBeVisible();
      await expect(page.locator('[data-testid="compare-telemetry-channels"]')).toBeVisible();
      await page.locator("#compare-tab-spectate").click();
      await expect(page.locator("[data-spectate-playback]")).toBeVisible();
      await page.locator("#compare-tab-compare").click();
      await page.locator("#compare-tab-spectate").click();
      await expect(page.locator("[data-spectate-playback]")).toBeVisible();
      expect(failed).toEqual([]);
      await expect.poll(() => calls.length).toBe(resource === "aligned" ? 1 : 2);
      expect(new Set(calls).size).toBe(calls.length);
      expect(partsBeforeLeaving + parts.length, "both laps load in parts").toBeGreaterThan(1);
      expect(new Set(parts).size, "switching views downloads no part twice").toBe(parts.length);
    } finally {
      release();
    }
  });
}
