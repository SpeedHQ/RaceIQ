import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { resetPanelLayouts } from "@raceiq/e2e-support/support/panel-layouts";

test.beforeEach(({ request }) => resetPanelLayouts(request));
test.afterEach(({ request }) => resetPanelLayouts(request));

test("Spectate draws two recorded laps in 3D and plays them", async ({ page, request }) => {
  test.setTimeout(60_000);
  const errors = collectBrowserErrors(page);
  const pair = await getDistinctPair(request, "fm-2023");
  await page.goto(`/fm23/compare?${compareQuery(pair)}&view=spectate`, { waitUntil: "domcontentloaded" });

  const scene = page.locator("[data-spectate-scene]");
  await expect(scene).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
  await expect(scene).toHaveAttribute("data-scene-error", "");
  const canvas = scene.locator("canvas").first();
  // Hides the buttons and the map above the canvas, which would make a blank picture pass.
  const spread = async () => {
    const picture = await canvas.screenshot({ style: "body * { visibility: hidden !important; } [data-spectate-scene] canvas:first-of-type { visibility: visible !important; }" });
    return Math.max(...(await sharp(picture).stats()).channels.map(({ stdev }) => stdev));
  };
  // The scene reports ready from its worker, before the browser has put the first frame on screen.
  await expect.poll(spread, { message: "the 3D picture is not one flat color" }).toBeGreaterThan(3);

  const clock = page.locator("[data-spectate-playback]");
  const before = Number(await clock.getAttribute("data-time"));
  await page.getByRole("button", { name: "Play replay", exact: true }).click();
  await expect.poll(async () => Number(await clock.getAttribute("data-time"))).toBeGreaterThan(before + 0.5);
  await page.getByRole("button", { name: "Pause replay", exact: true }).click();
  await expect(clock).toHaveAttribute("data-playing", "false");
  expect(errors.errors).toEqual([]);
});
