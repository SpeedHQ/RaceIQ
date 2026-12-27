import { expect, test, type Page } from "@playwright/test";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";
import { resetPanelLayouts, savedPanelLayout } from "@raceiq/e2e-support/support/panel-layouts";
import { actionsMenu } from "../../support/dock-actions";

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

async function startEdit(page: Page) {
  await actionsMenu(page).click();
  await page.getByRole("menuitem", { name: /^Edit dock/ }).click();
}

async function dragFrom(page: Page, selector: string, to: { x: number; y: number }) {
  const locator = page.locator(selector);
  await locator.scrollIntoViewIfNeeded();
  const box = (await locator.boundingBox())!;
  await page.mouse.move(box.x + Math.min(24, box.width / 4), box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

async function dragCard(page: Page, id: string, to: { x: number; y: number }) {
  const card = page.locator(`[data-dock-card="${id}"]`);
  // The catalog groups cards by category, so a base panel card can sit below the fold.
  await card.scrollIntoViewIfNeeded();
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

async function pointIn(page: Page, selector: string, vertical: number) {
  const box = (await page.locator(selector).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height * vertical };
}

test("Spectate title bars stack above and below panels to share a column", async ({ page, request, browser, baseURL }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  const telemetryId = "spectate-telemetry-panel", dataId = "spectate-data-panel", insightsId = "spectate-insights-panel";
  const key = "spectate-panel-width";
  const seeded = { widths: {}, railWidth: null, docked: [telemetryId, dataId], order: [telemetryId, dataId], knownPresets: ["classic"] };
  expect((await request.put(`/api/settings/panel-layouts/${key}`, { data: seeded })).ok()).toBe(true);
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  const workspace = page.locator("[data-spectate-workspace]");
  await expect(workspace).toBeVisible();
  const catalog = page.locator("[data-dock-catalog]");
  const columns = (target: Page = page) => target.locator("[data-spectate-workspace] [data-panel-column]").evaluateAll((items) =>
    items.map((column) => [...column.querySelectorAll(":scope > [data-panel-drop] > section")].map((section) => section.id)));
  const done = async () => {
    await page.locator("[data-dock-done]").click();
    await expect(catalog).toHaveCount(0);
  };
  await expect.poll(columns).toEqual([[telemetryId], [dataId]]);

  // AC26: outside edit mode a title bar drag changes nothing.
  await dragFrom(page, `[data-panel-titlebar="${dataId}"]`, await pointIn(page, `#${telemetryId}`, 0.8));
  expect(await columns()).toEqual([[telemetryId], [dataId]]);

  // Drop Data's title bar onto the lower half of Telemetry: one column, Data below.
  await startEdit(page);
  await expect(catalog).toBeVisible();
  await dragFrom(page, `[data-panel-titlebar="${dataId}"]`, await pointIn(page, `#${telemetryId}`, 0.8));
  await expect.poll(columns).toEqual([[telemetryId, dataId]]);
  await done();
  const rail = (await workspace.locator("[data-panel-rail]").boundingBox())!;
  const telemetryBox = (await page.locator(`#${telemetryId}`).boundingBox())!, dataBox = (await page.locator(`#${dataId}`).boundingBox())!;
  expect(dataBox.y).toBeGreaterThan(telemetryBox.y + telemetryBox.height - 1);
  expect(dataBox.width).toBeCloseTo(rail.width, 0);
  const dataBar = (await page.locator(`[data-panel-titlebar="${dataId}"]`).boundingBox())!;
  expect(dataBar.y).toBeGreaterThanOrEqual(dataBox.y - 1);
  expect(dataBar.y + dataBar.height).toBeLessThanOrEqual(dataBox.y + dataBox.height + 1);

  // The split between stacked panels resizes by pointer and keyboard.
  const split = workspace.getByRole("separator", { name: /^Resize .+ and .+$/ });
  const splitBox = (await split.boundingBox())!;
  await page.mouse.move(splitBox.x + splitBox.width / 2, splitBox.y + splitBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(splitBox.x + splitBox.width / 2, splitBox.y + splitBox.height / 2 + 80, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await page.locator(`#${telemetryId}`).boundingBox())!.height).toBeGreaterThan(telemetryBox.height + 60);
  const resized = Number(await split.getAttribute("aria-valuenow"));
  await split.press("ArrowUp");
  await expect.poll(async () => Number(await split.getAttribute("aria-valuenow"))).toBeLessThan(resized);

  // A catalog card dropped on the upper half docks above its target.
  await startEdit(page);
  await expect(catalog).toBeVisible();
  await dragCard(page, insightsId, await pointIn(page, `#${telemetryId}`, 0.2));
  await expect.poll(columns).toEqual([[insightsId, telemetryId, dataId]]);
  await expect(page.locator(`[data-panel-titlebar="${insightsId}"]`)).toBeVisible();
  await done();

  // Stacks and split survive reload.
  const telemetryHeight = (await page.locator(`#${telemetryId}`).boundingBox())!.height;
  await page.reload();
  await expect(workspace).toBeVisible();
  await expect.poll(columns).toEqual([[insightsId, telemetryId, dataId]]);
  await expect.poll(async () => (await page.locator(`#${telemetryId}`).boundingBox())!.height).toBeCloseTo(telemetryHeight, 0);

  // The arrangement is saved by the server, so a browser with empty storage gets it too.
  expect(await savedPanelLayout(request, key)).toMatchObject({ stacks: [[insightsId, telemetryId, dataId]] });
  const fresh = await browser.newContext({ baseURL, viewport: { width: 1600, height: 1000 } });
  try {
    const other = await fresh.newPage();
    await other.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
    await expect(other.locator("[data-spectate-workspace]")).toBeVisible();
    await expect.poll(() => columns(other)).toContainEqual([insightsId, telemetryId, dataId]);
  } finally {
    await fresh.close();
  }

  // Dropping a stacked title bar on another column's title bar gives it its own column again.
  await startEdit(page);
  await expect(catalog).toBeVisible();
  await dragFrom(page, `[data-panel-titlebar="${dataId}"]`, await pointIn(page, `[data-panel-titlebar="${insightsId}"]`, 0.5));
  await expect.poll(columns).toEqual([[dataId], [insightsId, telemetryId]]);
  await done();
  await page.reload();
  await expect(workspace).toBeVisible();
  await expect.poll(columns).toEqual([[dataId], [insightsId, telemetryId]]);
});
