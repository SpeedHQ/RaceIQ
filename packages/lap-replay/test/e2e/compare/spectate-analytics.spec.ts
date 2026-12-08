import { expect, test, type Page } from "@playwright/test";
import { getSeededLapMeta } from "../../../../../playwright/tests/support/seeded/laps";
import { compareQuery, getDistinctPair } from "../../../../../playwright/tests/seeded/compare/interaction-helpers";
import { resetPanelLayouts } from "../../support/panel-layouts";

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

async function seekTo(page: Page, fraction: number) {
  const seek = page.getByRole("slider", { name: "Replay position", exact: true });
  const bounds = await seek.boundingBox();
  if (!bounds) throw new Error("Replay position slider has no layout");
  await seek.click({ position: { x: 8 + (bounds.width - 16) * fraction, y: bounds.height / 2 } });
}

async function openData(page: Page, id: string) {
  const toggle = page.locator(`[data-panel-toggle="${id}"]`);
  if (await toggle.getAttribute("aria-expanded") === "false") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
}

test("Replay Data panel analyses the section under the cursor", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const lap = await getSeededLapMeta(request, "fm-2023");
  await page.goto(`/fm23/sessions/${lap.sessionId}/replay/${lap.id}`);
  await openData(page, "replay-data-panel");
  const analytics = page.locator("[data-spectate-analytics]");
  await expect(analytics).toBeVisible();
  await expect(analytics.locator("[data-analytics-legend]")).toHaveCount(0);

  await seekTo(page, 0.3);
  await expect.poll(() => analytics.getAttribute("data-analytics-window")).not.toBe("");
  const first = await analytics.getAttribute("data-analytics-window");
  for (const row of ["min-speed", "entry", "upshifts"]) {
    await expect(analytics.locator(`[data-analytics-row="${row}"] [data-analytics-value="a"]`)).not.toHaveText("—");
  }
  await expect(analytics.locator("[data-analytics-row='min-speed'] [data-analytics-value='a']")).toHaveText(/\d+ (km\/h|mph)/);

  await seekTo(page, 0.75);
  await expect.poll(() => analytics.getAttribute("data-analytics-window")).not.toBe(first);
});

test("Spectate Data panel compares both laps in the same section", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`, { waitUntil: "domcontentloaded" });
  await openData(page, "spectate-data-panel");
  const analytics = page.locator("[data-spectate-analytics]");
  await expect(analytics).toBeVisible();
  await expect(analytics.locator("[data-analytics-legend]")).toContainText("A − B");

  await seekTo(page, 0.5);
  await expect.poll(() => analytics.getAttribute("data-analytics-window")).not.toBe("");
  const minimum = analytics.locator("[data-analytics-row='min-speed'] [data-analytics-value]");
  await expect(minimum).toHaveCount(3);
  await expect(minimum.nth(0)).not.toHaveText("—");
  await expect(minimum.nth(1)).not.toHaveText("—");
  await expect(minimum.nth(2)).toHaveText(/^[+-]?\d+ (km\/h|mph)$/);
  await expect(analytics.locator("[data-analytics-group='delta'] [data-analytics-row='window'] [data-analytics-value]")).toHaveText(/^[+-]?\d+\.\d{3} s$/);
});
