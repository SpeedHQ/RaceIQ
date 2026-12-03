import { expect, test } from "@playwright/test";
import { getSeededLapMeta } from "../../../../../playwright/tests/support/seeded/laps";
type Envelope = { values: { semanticId: string; value: unknown }[] };
function lastRetainedPositionFrame(envelopes: Envelope[]) {
  const lastByClock = new Map<number, number>();
  for (let index = 0; index < envelopes.length; index++) {
    const clock = envelopes[index]!.values.find((value) => value.semanticId === "timing.current-lap")?.value;
    if (typeof clock === "number" && Number.isFinite(clock)) lastByClock.set(clock, index);
  }
  return [...lastByClock.values()].reverse().find((index) => {
    const values = envelopes[index]!.values;
    return ["motion.position-x", "motion.position-z"].every((id) => {
      const value = values.find((entry) => entry.semanticId === id)?.value;
      return typeof value === "number" && Number.isFinite(value);
    });
  }) ?? -1;
}

test("recording frame request waits for initialization and renders requested frame", async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    Object.assign(window, { __recording: true });
  });
  const lap = await getSeededLapMeta(request, "fm-2023");
  const response = await request.get(`/api/laps/${lap.id}/semantic-telemetry`, { headers: { "X-Game-Id": "fm-2023" } });
  expect(response.ok()).toBe(true);
  const replay = await response.json() as { envelopes: Envelope[] };
  const index = lastRetainedPositionFrame(replay.envelopes);
  expect(index).toBeGreaterThan(0);
  const frame = replay.envelopes[index]!;
  const expectedX = frame.values.find((value) => value.semanticId === "motion.position-x")!.value as number;
  const expectedZ = frame.values.find((value) => value.semanticId === "motion.position-z")!.value as number;

  const { promise: configGate, resolve: releaseConfigs } = Promise.withResolvers<void>();
  const { promise: configRequest, resolve: configRequestStarted } = Promise.withResolvers<void>();
  await page.route("**/api/car-model-configs", async (route) => {
    configRequestStarted();
    await configGate;
    await route.continue();
  });
  await page.goto(`/fm23/sessions/${lap.sessionId}/replay/${lap.id}`, { waitUntil: "domcontentloaded" });
  await configRequest;
  await expect.poll(() => page.evaluate(() => "__setFrame" in window ? typeof window.__setFrame : "undefined")).toBe("function");
  const seek = page.evaluate((target) => {
    if (!("__setFrame" in window) || typeof window.__setFrame !== "function") throw new Error("Recording hook unavailable");
    return window.__setFrame(target);
  }, index);
  releaseConfigs();
  await seek;
  const canvas = page.locator("[data-replay-scene] canvas[data-renderer-backend]");
  await expect(canvas).toBeVisible();
  await expect.poll(async () => Number(await canvas.getAttribute("data-a-x"))).toBeCloseTo(expectedX, 2);
  await expect.poll(async () => Number(await canvas.getAttribute("data-a-z"))).toBeCloseTo(expectedZ, 2);
});

test("recording frame request rejects when scene unmounts before initialization", async ({ page, request }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    Object.assign(window, { __recording: true });
  });
  const lap = await getSeededLapMeta(request, "fm-2023");
  const response = await request.get(`/api/laps/${lap.id}/semantic-telemetry`, { headers: { "X-Game-Id": "fm-2023" } });
  expect(response.ok()).toBe(true);
  const replay = await response.json() as { envelopes: Envelope[] };
  const index = lastRetainedPositionFrame(replay.envelopes);
  expect(index).toBeGreaterThan(0);
  const { promise: configGate, resolve: releaseConfigs } = Promise.withResolvers<void>();
  const { promise: configRequest, resolve: configRequestStarted } = Promise.withResolvers<void>();
  await page.route("**/api/car-model-configs", async (route) => {
    configRequestStarted();
    await configGate;
    await route.continue();
  });
  await page.goto(`/fm23/sessions/${lap.sessionId}/replay/${lap.id}`, { waitUntil: "domcontentloaded" });
  await configRequest;
  await expect.poll(() => page.evaluate(() => "__setFrame" in window ? typeof window.__setFrame : "undefined")).toBe("function");
  const requestResult = page.evaluate((target) => {
    if (!("__setFrame" in window) || typeof window.__setFrame !== "function") throw new Error("Recording hook unavailable");
    return window.__setFrame(target).then(() => "resolved", (error: Error) => error.message);
  }, index);
  await page.locator("[data-replay-page-header]").getByRole("button", { name: "Sessions" }).click();
  await expect(requestResult).resolves.toBe("Scene runtime disposed");
  releaseConfigs();
});
