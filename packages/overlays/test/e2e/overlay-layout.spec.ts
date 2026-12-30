import { expect, test, type Locator, type Page } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

import { getDisplayedLayout, layoutOf, openGameOverlay, overlaySettings, placement } from "./support/overlay-settings";

const settings = overlaySettings(runtime.seeded.dataDir);
let original: ReturnType<typeof settings.read>;

test.beforeAll(() => { original = settings.read(); });
test.afterAll(() => settings.write(original));

async function dragBy(page: Page, handle: Locator, dx: number, dy: number): Promise<void> {
  const box = await handle.boundingBox();
  expect(box, "drag handle is laid out").not.toBeNull();
  const startX = box!.x + box!.width / 2;
  const startY = box!.y + box!.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 10 });
  await page.mouse.up();
}

test("a widget dragged in the layout preview keeps its place after saving and reloading", async ({ page, request }) => {
  test.setTimeout(120_000);
  settings.setActiveLayout(layoutOf([placement("delta", 100, 100), placement("fuel", 900, 500)]));
  const gameOverlay = await openGameOverlay(page);
  await dragBy(page, gameOverlay.previewBox("Delta"), 80, 50);
  await expect(gameOverlay.unsaved).toBeVisible();

  await gameOverlay.layoutSelect.selectOption({ label: "Practice starter" });
  await page.getByRole("dialog").getByRole("button", { name: "Keep editing", exact: true }).click();
  await gameOverlay.saveLayout.click();
  await expect(gameOverlay.unsaved).toBeHidden();

  const [delta, fuel] = (await getDisplayedLayout(request)).placements;
  expect(delta!.x).toBeGreaterThan(100);
  expect(delta!.y).toBeGreaterThan(100);
  expect(delta).toMatchObject({ widget: "delta", width: 420, height: 260 });
  expect(fuel).toMatchObject({ widget: "fuel", x: 900, y: 500 });

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(gameOverlay.previewBox("Delta")).toBeVisible({ timeout: 30_000 });
  await expect(gameOverlay.unsaved).toBeHidden();
  expect((await getDisplayedLayout(request)).placements).toEqual([delta, fuel]);
});
