import { expect, test } from "@playwright/test";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";

const installed = "/api/replay/f1-scene/car.glb";
const bundled = "/models/f1_2025_mclaren_mcl39_optimised.glb";

test("F1 replay requests the installed car and keeps virtual wheels on the bundled car", async ({ page, request, baseURL }, testInfo) => {
  const pair = await getDistinctPair(request, "f1-2025");
  await page.route(`**${installed}`, route => route.fulfill({ status: 404 }));
  const carRequests: string[] = [];
  page.on("request", sent => { if (new URL(sent.url()).pathname === installed) carRequests.push(sent.url()); });
  const dashboard = new URL(baseURL!);
  dashboard.hostname = "127.0.0.1";
  await page.goto(new URL(`/f125/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`, dashboard).href);
  await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
  const canvas = page.locator("canvas[data-a-model-path]");
  for (const side of ["a", "b"]) {
    await expect(canvas).toHaveAttribute(`data-${side}-model-path`, bundled);
    await expect(canvas).toHaveAttribute(`data-${side}-wheel-count`, "4");
  }
  expect(carRequests, "installed car is requested before falling back").not.toEqual([]);
  const wheel = page.locator('[data-replay-steering-wheel="a"]').getByRole("img", { name: "steering wheel" });
  await expect(wheel).toBeVisible();
  const rotation = () => wheel.locator("..").evaluate(el => (el as HTMLElement).style.transform);
  const initial = await rotation();
  await page.getByRole("button", { name: "Play replay" }).click();
  await expect.poll(rotation).not.toBe(initial);
  await page.getByRole("button", { name: "Pause replay" }).click();
  await page.screenshot({ path: testInfo.outputPath("f1-car.png") });
});
