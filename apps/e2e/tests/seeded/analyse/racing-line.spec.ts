import { setTimeout as delay } from "node:timers/promises";

import { expect, test, type Page } from "@playwright/test";

import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { gameRows, openAnalyseLap } from "./fixtures";

const BUILD_TIMEOUT = 90_000;
const PERSONAL_TOGGLE = '[data-personal-line-toggle]';
const SCENE = "[data-personal-line-points]";

async function accBrandsHatchLap(request: Parameters<typeof gameRows>[0]): Promise<LapMeta> {
  const laps = await gameRows<LapMeta>(request, "laps", "acc");
  const candidates = laps.filter((lap) => lap.lapTime > 10);
  const byGroup = new Map<string, LapMeta[]>();
  for (const lap of candidates) {
    const key = `${lap.trackId}:${lap.carId}`;
    byGroup.set(key, [...(byGroup.get(key) ?? []), lap]);
  }
  const group = [...byGroup.values()].sort((a, b) => b.length - a.length)[0];
  if (!group) throw new Error("Missing seeded ACC laps");
  return group.find((lap) => lap.isValid) ?? group[0]!;
}

async function openRacingLinePanel(page: Page, tab: "Corners" | "Grip" = "Corners") {
  const toggle = page.locator('[data-panel-toggle="replay-racing-line-panel"]');
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  const panel = page.locator("#replay-racing-line-panel");
  await expect(panel.getByTestId("racing-line-panel")).toBeVisible();
  if (tab === "Grip") await panel.getByRole("tab").nth(1).click();
  return panel;
}

async function sceneCount(page: Page, attribute: string): Promise<number> {
  const value = await page.locator(SCENE).first().getAttribute(attribute);
  return Number(value ?? 0);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.removeItem("spectate-personal-line");
    localStorage.setItem("replay-racing-line-open", "false");
  });
});

test("ACC lap: overlay toggles personal line, brake markers and target speed series", async ({ page, request }) => {
  test.setTimeout(150_000);
  const lap = await accBrandsHatchLap(request);
  await openAnalyseLap(page, lap, "acc");

  const toggle = page.locator(PERSONAL_TOGGLE);
  await expect(toggle).toBeVisible();
  await expect(toggle).toBeEnabled({ timeout: BUILD_TIMEOUT });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(await sceneCount(page, "data-personal-line-points")).toBe(0);
  expect(await sceneCount(page, "data-excursion-segments")).toBe(0);

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect.poll(() => sceneCount(page, "data-personal-line-points")).toBeGreaterThan(0);
  expect(await sceneCount(page, "data-personal-line-brake-markers")).toBeGreaterThan(0);

  const telemetryToggle = page.locator('[data-panel-toggle="replay-telemetry-panel"]');
  if ((await telemetryToggle.getAttribute("aria-pressed")) !== "true") await telemetryToggle.click();
  await page.locator("#replay-telemetry-panel").getByRole("tab", { name: "Dynamics" }).click();
  await expect(page.locator('#replay-telemetry-panel [data-target-speed-series="on"]').first()).toBeVisible();

  const row = page.locator('#replay-telemetry-panel [data-target-speed-series="on"]').first();
  const minima = JSON.parse((await row.getAttribute("data-speed-minima")) ?? "[]") as { index: number; driven: number | null; target: number | null }[];
  const personal = await (await request.get(`/api/racing-line?trackId=${lap.trackId}&carId=${lap.carId}`, { headers: { "X-Game-Id": "acc" } })).json() as { status: string; corners: { index: number; brakeAt: number; fullThrottleAt: number }[] };
  expect(personal.status).toBe("ready");
  expect(minima).toHaveLength(personal.corners.length);
  for (const corner of personal.corners) {
    const found = minima.find((item) => item.index === corner.index);
    expect(found?.driven, `driven minimum in corner ${corner.index}`).not.toBeNull();
    expect(found?.target, `target minimum in corner ${corner.index}`).not.toBeNull();
    expect(Math.abs(found!.driven! - found!.target!), `corner ${corner.index} minima within its window`).toBeLessThanOrEqual(corner.fullThrottleAt - corner.brakeAt);
  }

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect.poll(() => sceneCount(page, "data-personal-line-points")).toBe(0);
  expect(await sceneCount(page, "data-personal-line-brake-markers")).toBe(0);
  expect(await sceneCount(page, "data-excursion-segments")).toBe(0);
});

test("ACC lap: computing state precedes ready corner targets and grip envelope", async ({ page, request }) => {
  test.setTimeout(150_000);
  const lap = await accBrandsHatchLap(request);
  await page.route("**/api/laps/*/racing-line", async (route) => {
    await delay(1_500);
    await route.continue();
  });
  await page.route("**/api/racing-line?*", async (route) => {
    await delay(1_500);
    await route.continue();
  });
  await openAnalyseLap(page, lap, "acc");
  const panel = await openRacingLinePanel(page);

  await expect(panel.locator('[data-testid="corner-targets-computing"], [data-testid="corner-targets"]').first()).toBeVisible({ timeout: BUILD_TIMEOUT });
  await expect(panel.getByTestId("corner-targets")).toBeVisible({ timeout: BUILD_TIMEOUT });
  expect(await panel.locator("[data-corner-index]").count()).toBe(9);

  await panel.getByRole("tab").nth(1).click();
  const grip = panel.getByTestId("grip-envelope");
  await expect(grip).toBeVisible({ timeout: BUILD_TIMEOUT });
  expect(Number(await grip.getAttribute("data-demonstrated-bins"))).toBeGreaterThan(0);
  expect(Number(await grip.getAttribute("data-saturated-bins"))).toBeGreaterThan(0);
});

test("ACC lap: corner target row seeks replay to that corner", async ({ page, request }) => {
  test.setTimeout(150_000);
  const lap = await accBrandsHatchLap(request);
  await openAnalyseLap(page, lap, "acc");
  const panel = await openRacingLinePanel(page);
  const rows = panel.locator("[data-corner-index]");
  await expect(rows).toHaveCount(9, { timeout: BUILD_TIMEOUT });

  const clock = page.locator("[data-spectate-playback]");
  await page.getByRole("slider", { name: "Replay position", exact: true }).press("Home");
  await expect(clock).toHaveAttribute("data-time", "0");
  await rows.nth(4).click();
  await expect.poll(async () => Number(await clock.getAttribute("data-time"))).toBeGreaterThan(0);
  const first = Number(await clock.getAttribute("data-a-distance"));
  expect(first).toBeGreaterThan(0);

  await rows.nth(7).click();
  await expect.poll(async () => Number(await clock.getAttribute("data-a-distance"))).toBeGreaterThan(first);
});

test("AC Evo track-limits lap shows excursion segments with overlay on", async ({ page, request }) => {
  test.setTimeout(150_000);
  const laps = await gameRows<LapMeta>(request, "laps", "ac-evo");
  const lap = laps.find((candidate) => /track limits/i.test(candidate.invalidReason ?? ""));
  if (!lap) throw new Error("Missing seeded AC Evo track-limits lap");
  await openAnalyseLap(page, lap, "ac-evo");

  const toggle = page.locator(PERSONAL_TOGGLE);
  await expect(toggle).toBeEnabled({ timeout: BUILD_TIMEOUT });
  expect(await sceneCount(page, "data-excursion-segments")).toBe(0);
  await toggle.click();
  await expect.poll(() => sceneCount(page, "data-excursion-segments")).toBeGreaterThan(0);
  expect(await sceneCount(page, "data-personal-line-points")).toBeGreaterThan(0);
});

test("F1 lap exposes neither the personal line toggle nor the racing line panel", async ({ page, request }) => {
  test.setTimeout(60_000);
  const lap = await getSeededLapMeta(request, "f1-2025");
  await openAnalyseLap(page, lap, "f125");
  await expect(page.locator('[data-panel-toggle="replay-insights-panel"]')).toBeVisible();
  await expect(page.locator(PERSONAL_TOGGLE)).toHaveCount(0);
  await expect(page.locator('[data-panel-toggle="replay-racing-line-panel"]')).toHaveCount(0);
});
