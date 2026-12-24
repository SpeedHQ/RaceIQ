import { expect, test } from "@playwright/test";
import { compareQuery, getDistinctPair } from "@raceiq/e2e-support/compare/interaction-helpers";

const installedPrefix = "/api/replay/evo-scene/car.glb";

test("AC EVO replay requests the installed car and keeps virtual wheels on the bundled car", async ({ page, request, baseURL }) => {
  const pair = await getDistinctPair(request, "ac-evo");
  await page.route(`**${installedPrefix}*`, route => route.fulfill({ status: 404 }));
  const carRequests: string[] = [];
  page.on("request", sent => { if (new URL(sent.url()).pathname === installedPrefix) carRequests.push(sent.url()); });
  const dashboard = new URL(baseURL!);
  dashboard.hostname = "127.0.0.1";
  await page.goto(new URL(`/ac-evo/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`, dashboard).href);
  await expect(page.locator("[data-spectate-scene]")).toHaveAttribute("data-scene-ready", "true", { timeout: 30_000 });
  const canvas = page.locator("canvas[data-a-model-path]");
  for (const side of ["a", "b"]) {
    await expect(canvas).not.toHaveAttribute(`data-${side}-model-path`, new RegExp(`^${installedPrefix}`));
    await expect(canvas).toHaveAttribute(`data-${side}-wheel-count`, "4");
  }
  expect(carRequests, "installed car is requested before falling back").not.toEqual([]);
});
