import { expect, test, type Page } from "@playwright/test";
import { compareQuery, getDistinctPair } from "../../../../../playwright/tests/seeded/compare/interaction-helpers";
import { resetPanelLayouts, savedPanelLayout } from "../../support/panel-layouts";

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

async function dragTo(page: Page, from: string, to: { x: number; y: number }) {
  const tab = page.locator(`[data-panel-toggle="${from}"]`);
  await tab.scrollIntoViewIfNeeded();
  const box = (await tab.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
}

async function pointIn(page: Page, selector: string, vertical: number) {
  const box = (await page.locator(selector).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height * vertical };
}

test("Spectate tabs stack above and below panels to share a column", async ({ page, request, browser, baseURL }) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
  const workspace = page.locator("[data-spectate-workspace]");
  await expect(workspace).toBeVisible();
  const telemetryId = "spectate-telemetry-panel", dataId = "spectate-data-panel", insightsId = "spectate-insights-panel";
  const tab = (id: string) => page.locator(`[data-panel-toggle="${id}"]`);
  for (const id of await page.locator("[data-panel-toggle]").evaluateAll((buttons) => buttons.map((button) => button.getAttribute("data-panel-toggle")!))) {
    const open = id === telemetryId || id === dataId;
    if (await tab(id).getAttribute("aria-expanded") !== String(open)) await tab(id).click({ position: { x: 10, y: 10 } });
  }
  const columns = () => workspace.locator("[data-panel-column]").evaluateAll((items) =>
    items.map((column) => [...column.querySelectorAll(":scope > [data-panel-drop] > section")].map((section) => section.id)));
  await expect.poll(columns).toHaveLength(2);

  // Drop Data onto the lower half of Telemetry: one column, Data below.
  await dragTo(page, dataId, await pointIn(page, `#${telemetryId}`, 0.8));
  await expect.poll(columns).toEqual([[telemetryId, dataId]]);
  const rail = (await workspace.locator("[data-panel-rail]").boundingBox())!;
  const telemetryBox = (await page.locator(`#${telemetryId}`).boundingBox())!, dataBox = (await page.locator(`#${dataId}`).boundingBox())!;
  expect(dataBox.y).toBeGreaterThan(telemetryBox.y + telemetryBox.height - 1);
  expect(dataBox.width).toBeCloseTo(rail.width, 0);
  await expect(page.locator(`[data-panel-header="${dataId}"][data-panel-inline]`)).toBeVisible();

  // The split between stacked panels resizes by pointer and keyboard.
  const split = page.getByRole("separator", { name: `Resize ${await tab(telemetryId).innerText()} and ${await tab(dataId).innerText()}`, exact: true });
  const splitBox = (await split.boundingBox())!;
  await page.mouse.move(splitBox.x + splitBox.width / 2, splitBox.y + splitBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(splitBox.x + splitBox.width / 2, splitBox.y + splitBox.height / 2 + 80, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await page.locator(`#${telemetryId}`).boundingBox())!.height).toBeGreaterThan(telemetryBox.height + 60);
  const resized = Number(await split.getAttribute("aria-valuenow"));
  await split.press("ArrowUp");
  await expect.poll(async () => Number(await split.getAttribute("aria-valuenow"))).toBeLessThan(resized);

  // A closed tab dropped on the upper half opens above its target.
  await dragTo(page, insightsId, await pointIn(page, `#${telemetryId}`, 0.2));
  await expect(tab(insightsId)).toHaveAttribute("aria-expanded", "true");
  await expect.poll(columns).toEqual([[insightsId, telemetryId, dataId]]);

  // Stacks and split survive reload.
  const telemetryHeight = (await page.locator(`#${telemetryId}`).boundingBox())!.height;
  await page.reload();
  await expect(workspace).toBeVisible();
  await expect.poll(columns).toEqual([[insightsId, telemetryId, dataId]]);
  await expect.poll(async () => (await page.locator(`#${telemetryId}`).boundingBox())!.height).toBeCloseTo(telemetryHeight, 0);

  // The arrangement is saved by the server, so a browser with empty storage gets it too.
  expect(await savedPanelLayout(request, "spectate-panel-width")).toMatchObject({ stacks: [[insightsId, telemetryId, dataId]] });
  const fresh = await browser.newContext({ baseURL, viewport: { width: 1600, height: 1000 } });
  try {
    const other = await fresh.newPage();
    await other.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`);
    await expect(other.locator("[data-spectate-workspace]")).toBeVisible();
    for (const id of [telemetryId, dataId, insightsId]) {
      const toggle = other.locator(`[data-panel-toggle="${id}"]`);
      if (await toggle.getAttribute("aria-expanded") !== "true") await toggle.click({ position: { x: 10, y: 10 } });
    }
    await expect.poll(() => other.locator("[data-panel-column]").evaluateAll((items) =>
      items.map((column) => [...column.querySelectorAll(":scope > [data-panel-drop] > section")].map((section) => section.id))))
      .toContainEqual([insightsId, telemetryId, dataId]);
  } finally {
    await fresh.close();
  }

  // Dropping a stacked tab on a column header gives it its own column again.
  await dragTo(page, dataId, await pointIn(page, `[data-panel-header="${insightsId}"]`, 0.5));
  await expect.poll(columns).toEqual([[dataId], [insightsId, telemetryId]]);
  // Alt+ArrowRight steps a stacked tab out to its own column.
  await tab(telemetryId).press("Alt+ArrowRight");
  await expect.poll(columns).toEqual([[dataId], [insightsId], [telemetryId]]);
  await expect(tab(telemetryId)).toBeFocused();
});
