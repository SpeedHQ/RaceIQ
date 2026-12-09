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

test("Replay Data panel shows no analysis widgets; the Corners page analyses the section under the cursor", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const lap = await getSeededLapMeta(request, "fm-2023");
  await page.goto(`/fm23/sessions/${lap.sessionId}/replay/${lap.id}`);
  await expect(page.locator("section#replay-data-panel")).toBeVisible();
  await expect(page.locator("section#replay-data-panel [data-spectate-analytics]")).toHaveCount(0);

  await page.keyboard.press("Alt+5");
  const apex = page.locator("section#replay-analytics-apex [data-spectate-analytics]");
  await expect(apex).toBeVisible();
  await expect(apex.locator("[data-analytics-legend]")).toHaveCount(0);

  await seekTo(page, 0.3);
  await expect.poll(() => apex.getAttribute("data-analytics-window")).not.toBe("");
  const first = await apex.getAttribute("data-analytics-window");
  await expect(apex.locator("[data-analytics-row='min-speed'] [data-analytics-value='a']")).toHaveText(/\d+ (km\/h|mph)/);
  await expect(page.locator("section#replay-analytics-throttle [data-analytics-row='partial'] [data-analytics-value='a']")).not.toHaveText("—");

  await seekTo(page, 0.75);
  await expect.poll(() => apex.getAttribute("data-analytics-window")).not.toBe(first);
});

test("Spectate Data panel shows no analysis widgets; the Corners page compares both laps in the same section", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`, { waitUntil: "domcontentloaded" });
  await expect(page.locator("section#spectate-data-panel")).toBeVisible();
  await expect(page.locator("section#spectate-data-panel [data-spectate-analytics]")).toHaveCount(0);

  await page.keyboard.press("Alt+5");
  const apex = page.locator("section#spectate-analytics-apex [data-spectate-analytics]");
  await expect(apex).toBeVisible();
  await expect(apex.locator("[data-analytics-legend]")).toContainText("A − B");

  await seekTo(page, 0.5);
  await expect.poll(() => apex.getAttribute("data-analytics-window")).not.toBe("");
  const minimum = apex.locator("[data-analytics-row='min-speed'] [data-analytics-value]");
  await expect(minimum).toHaveCount(3);
  await expect(minimum.nth(0)).not.toHaveText("—");
  await expect(minimum.nth(1)).not.toHaveText("—");
  await expect(minimum.nth(2)).toHaveText(/^[+-]?\d+ (km\/h|mph)$/);
  await expect(page.locator("section#spectate-analytics-delta [data-analytics-row='window'] [data-analytics-value]")).toHaveText(/^[+-]?\d+\.\d{3} s$/);
});

test("Basics page docks its widgets under one section header and follows the cursor", async ({ page, request }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  await expect(page.locator("[data-spectate-workspace]")).toBeVisible();
  await page.getByRole("button", { name: "Basics", exact: true }).click();
  for (const widget of ["coach", "pedals", "gain-loss", "grip-gauge", "tire-picture"]) await expect(page.locator(`[data-dock-basics-widget="${widget}"]`)).toBeVisible();

  const scope = page.locator("[data-dock-scope]");
  const current = page.locator("[data-gain-loss-row='current']");
  await seekTo(page, 0.3);
  await expect(page.locator("[data-coach-headline]")).toHaveText(/\S/);
  await expect(scope).toHaveText(/\S/);
  const first = await scope.textContent(), firstRow = await current.textContent();
  await seekTo(page, 0.75);
  await expect(scope).not.toHaveText(first!);
  await expect(current).not.toHaveText(firstRow!);

  // Every column fills the dock exactly: nothing scrolls and nothing is left empty.
  expect(await page.locator("[data-panel-column]").evaluateAll((columns) => columns.every((column) => column.scrollHeight === column.clientHeight))).toBe(true);
});
