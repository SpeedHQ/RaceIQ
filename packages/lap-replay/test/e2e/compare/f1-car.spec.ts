import { env } from "node:process";
import { expect, test } from "@playwright/test";
import { compareQuery, getDistinctPair } from "../../../../../playwright/tests/seeded/compare/interaction-helpers";

const installed = "/api/replay/f1-scene/car.glb";
const bundled = "/models/f1_2025_mclaren_mcl39_optimised.glb";

for (const unavailable of [false, true]) {
  test(`F1 replay keeps virtual wheels with ${unavailable ? "unavailable" : "installed"} car`, async ({ page, request, baseURL }, testInfo) => {
    test.skip(!unavailable && !env.F1_25_DIR, "Set F1_25_DIR to exercise the installed game archive.");
    const pair = await getDistinctPair(request, "f1-2025");
    const split = page.getByRole("button", { name: "Split recordings", exact: true });
    await page.addLocatorHandler(split, () => split.click());
    if (unavailable) await page.route(`**${installed}`, route => route.fulfill({ status: 404 }));
    const response = page.waitForResponse(r => new URL(r.url()).pathname === installed);
    const dashboard = new URL(baseURL!);
    dashboard.hostname = "127.0.0.1";
    const url = unavailable ? `/f125/compare?${compareQuery(pair)}&view=spectate&forceWebGL=true`
      : `/f125/sessions/${pair.lapA.sessionId}/replay/${pair.lapA.id}?forceWebGL=true`;
    await page.goto(new URL(url, dashboard).href);
    expect((await response).status()).toBe(unavailable ? 404 : 200);
    const canvas = page.locator("canvas[data-a-model-path]");
    for (const side of unavailable ? ["a", "b"] : ["a"]) {
      await expect(canvas).toHaveAttribute(`data-${side}-model-path`, unavailable ? bundled : installed);
      await expect(canvas).toHaveAttribute(`data-${side}-wheel-count`, "4");
    }
    const wheel = page.locator('[data-replay-steering-wheel="a"]').getByRole("img", { name: "steering wheel" });
    await expect(wheel).toBeVisible();
    const rotation = () => wheel.locator("..").evaluate(el => (el as HTMLElement).style.transform);
    const initial = await rotation();
    await page.getByRole("button", { name: "Play replay" }).click();
    await expect.poll(rotation).not.toBe(initial);
    await page.getByRole("button", { name: "Pause replay" }).click();
    await canvas.hover();
    for (let step = 0; step < 20 && Number(await canvas.getAttribute("data-camera-radius")) > 12; step++) {
      const before = await canvas.getAttribute("data-render-count");
      await page.mouse.wheel(0, -400);
      await expect.poll(() => canvas.getAttribute("data-render-count")).not.toBe(before);
    }
    await expect(canvas).toHaveAttribute("data-a-car-visible", "true");
    await page.screenshot({ path: testInfo.outputPath("f1-car.png") });
  });
}
