import { env } from "node:process";
import { expect, test } from "@playwright/test";
import { compareQuery, getDistinctPair } from "../../../../../playwright/tests/seeded/compare/interaction-helpers";

const installedPrefix = "/api/replay/evo-scene/car.glb";

for (const unavailable of [false, true]) {
  test(`AC EVO replay keeps virtual wheels with ${unavailable ? "unavailable" : "installed"} car`, async ({ page, request, baseURL }) => {
    test.skip(!unavailable && !env.AC_EVO_KSPKG, "Set AC_EVO_KSPKG to exercise the installed game archive.");
    const pair = await getDistinctPair(request, "ac-evo");
    const split = page.getByRole("button", { name: "Split recordings", exact: true });
    await page.addLocatorHandler(split, () => split.click());
    if (unavailable) await page.route(`**${installedPrefix}*`, route => route.fulfill({ status: 404 }));
    const response = page.waitForResponse(r => new URL(r.url()).pathname === installedPrefix);
    const dashboard = new URL(baseURL!);
    dashboard.hostname = "127.0.0.1";
    await page.goto(new URL(`/ac-evo/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`, dashboard).href);
    expect((await response).status()).toBe(unavailable ? 404 : 200);
    const canvas = page.locator("canvas[data-a-model-path]");
    for (const side of ["a", "b"]) {
      if (unavailable) await expect(canvas).not.toHaveAttribute(`data-${side}-model-path`, new RegExp(`^${installedPrefix}`));
      else await expect(canvas).toHaveAttribute(`data-${side}-model-path`, new RegExp(`^${installedPrefix}\\?carId=`));
      await expect(canvas).toHaveAttribute(`data-${side}-wheel-count`, "4");
    }
    // Spectate opens on the whole-circuit overview, where cars give way to position labels.
    await canvas.hover();
    for (let step = 0; step < 20 && Number(await canvas.getAttribute("data-camera-radius")) > 12; step++) {
      const before = await canvas.getAttribute("data-render-count");
      await page.mouse.wheel(0, -400);
      await expect.poll(() => canvas.getAttribute("data-render-count")).not.toBe(before);
    }
    await expect(canvas).toHaveAttribute("data-a-car-visible", "true");
  });
}
