import { expect, test, type Locator, type Page, type Route } from "@playwright/test";

import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";
import { selectRacingLineMode } from "@raceiq/e2e-support/compare/interaction-helpers";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { gameRows, openAnalyseLap } from "./fixtures";

const BUILD_TIMEOUT = 90_000;
const LINE_BUTTON = "[data-racing-line-mode]";
const SCENE = "[data-personal-line-points]";

const ACC_BRANDS_HATCH_TRACK_ID = "2";

async function accBrandsHatchLap(request: Parameters<typeof gameRows>[0]): Promise<LapMeta> {
  const laps = await gameRows<LapMeta>(request, "laps", "acc");
  const brands = laps.filter((lap) => String(lap.trackId) === ACC_BRANDS_HATCH_TRACK_ID && lap.isValid && lap.lapTime > 10);
  const byCar = new Map<string, LapMeta[]>();
  for (const lap of brands) byCar.set(String(lap.carId), [...(byCar.get(String(lap.carId)) ?? []), lap]);
  const group = [...byCar.values()].sort((a, b) => b.length - a.length)[0];
  if (!group) throw new Error(`Missing valid seeded ACC Brands Hatch lap (trackId ${ACC_BRANDS_HATCH_TRACK_ID})`);
  return group[0]!;
}

async function openRacingLinePanel(page: Page, tab: "Corners" | "Grip" = "Corners") {
  const pages = page.locator("[data-dock-pages]");
  await pages.getByRole("button", { name: "Classic", exact: true }).click();
  await pages.getByRole("button", { name: "Racing line", exact: true }).click();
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
    if (sessionStorage.getItem("racing-line-spec-reset")) return;
    sessionStorage.setItem("racing-line-spec-reset", "true");
    localStorage.removeItem("spectate-racing-line-mode");
    localStorage.setItem("replay-racing-line-open", "false");
  });
});

test("ACC lap: overlay toggles personal line, brake markers and target speed series", async ({ page, request }) => {
  test.setTimeout(150_000);
  const lap = await accBrandsHatchLap(request);
  await openAnalyseLap(page, lap, "acc");

  const toggle = page.locator(LINE_BUTTON);
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute("data-racing-line-mode", "off");
  expect(await sceneCount(page, "data-personal-line-points")).toBe(0);
  expect(await sceneCount(page, "data-excursion-segments")).toBe(0);

  await selectRacingLineMode(toggle, "personal");
  await expect.poll(() => sceneCount(page, "data-personal-line-points")).toBeGreaterThan(0);
  expect(await sceneCount(page, "data-personal-line-brake-markers")).toBeGreaterThan(0);
  expect(await sceneCount(page, "data-personal-line-throttle-markers")).toBeGreaterThan(0);
  const canvas = page.locator(`${SCENE} canvas[data-renderer-backend]`).first();
  for (let step = 0; step < 32 && await canvas.getAttribute("data-native-view-visible") !== "true"; step++) {
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.48);
    await page.mouse.wheel(0, -360);
    await page.evaluate(() => {
      const { promise, resolve } = Promise.withResolvers<void>();
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      return promise;
    });
  }
  await expect(canvas).toHaveAttribute("data-native-view-visible", "true");
  await expect(canvas).toHaveAttribute("data-personal-line-banner", /^(brake|throttle-on|throttle)$/);

  await page.locator("[data-dock-pages]").getByRole("button", { name: "Classic", exact: true }).click();
  await page.locator("#replay-telemetry-panel").getByRole("tab", { name: "Dynamics" }).click();
  await expect(page.locator('#replay-telemetry-panel [data-target-speed-series="on"]').first()).toBeVisible();

  await selectRacingLineMode(toggle, "off");
  await expect.poll(() => sceneCount(page, "data-personal-line-points")).toBe(0);
  expect(await sceneCount(page, "data-personal-line-brake-markers")).toBe(0);
  expect(await sceneCount(page, "data-personal-line-throttle-markers")).toBe(0);
  await expect(page.locator(`${SCENE} canvas[data-renderer-backend]`).first()).toHaveAttribute("data-personal-line-banner", "");
  expect(await sceneCount(page, "data-excursion-segments")).toBe(0);
});

test("ACC lap: computing state precedes ready corner targets and grip envelope", async ({ page, request }) => {
  test.setTimeout(150_000);
  const lap = await accBrandsHatchLap(request);
  let holdComputing = true;
  const serveComputingFirst = async (route: Route) => {
    if (holdComputing) {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ status: "computing", retryAfterMs: 500 }) });
      return;
    }
    await route.continue();
  };
  await page.route("**/api/laps/*/racing-line", serveComputingFirst);
  await page.route("**/api/racing-line?*", serveComputingFirst);
  await openAnalyseLap(page, lap, "acc");
  const panel = await openRacingLinePanel(page);
  await expect(page.locator(LINE_BUTTON)).toHaveAttribute("data-racing-line-mode", "personal");

  await expect(panel.getByTestId("corner-targets-computing")).toBeVisible({ timeout: BUILD_TIMEOUT });
  holdComputing = false;
  await expect(panel.getByTestId("corner-targets")).toBeVisible({ timeout: BUILD_TIMEOUT });
  await expect(panel.locator("[data-corner-index]").first()).toBeVisible();

  await panel.getByRole("tab").nth(1).click();
  await expect(panel.getByTestId("grip-envelope")).toBeVisible({ timeout: BUILD_TIMEOUT });
  await expect(panel.getByTestId("racing-line-generator")).toBeVisible();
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

  const toggle = page.locator(LINE_BUTTON);
  await expect(toggle).toBeVisible({ timeout: BUILD_TIMEOUT });
  expect(await sceneCount(page, "data-excursion-segments")).toBe(0);
  await selectRacingLineMode(toggle, "personal");
  await expect.poll(() => sceneCount(page, "data-excursion-segments"), { timeout: BUILD_TIMEOUT }).toBeGreaterThan(0);
  expect(await sceneCount(page, "data-personal-line-points")).toBeGreaterThan(0);
});

test("F1 lap exposes the racing line button and the racing line panel", async ({ page, request }) => {
  test.setTimeout(60_000);
  const lap = await getSeededLapMeta(request, "f1-2025");
  await openAnalyseLap(page, lap, "f125");
  await expect(page.locator("[data-dock-pages]").getByRole("button", { name: "Racing line", exact: true })).toBeVisible();
  await expect(page.locator(LINE_BUTTON)).toHaveCount(1);
});

type BoundariesPayload = { raceLineSource: "game" | "generated" | null; generatedRaceLine: unknown[] | null };

test("ACC lap: generated racing line toggle appears for game lines and persists across reload", async ({ page, request }) => {
  test.setTimeout(120_000);
  const lap = await accBrandsHatchLap(request);
  const boundaries = page.waitForResponse((response) => response.url().includes("/api/track-boundaries/") && response.ok());
  await openAnalyseLap(page, lap, "acc");
  const payload = await (await boundaries).json() as BoundariesPayload;
  expect(payload.raceLineSource).toBe("game");
  expect(payload.generatedRaceLine?.length ?? 0).toBeGreaterThan(10);

  const toggle = page.locator(LINE_BUTTON);
  await expect(toggle).toBeVisible({ timeout: BUILD_TIMEOUT });
  await expect(toggle).toHaveAttribute("data-racing-line-mode", "off");
  await toggle.click();
  await expect(toggle).toHaveAttribute("data-racing-line-mode", "track");
  await toggle.click();
  await expect(toggle).toHaveAttribute("data-racing-line-mode", "generated");
  expect(await page.evaluate(() => localStorage.getItem("spectate-racing-line-mode"))).toBe("generated");

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(LINE_BUTTON)).toHaveAttribute("data-racing-line-mode", "generated", { timeout: BUILD_TIMEOUT });
});

test("F1 lap without a game racing line skips the generated line mode", async ({ page, request }) => {
  test.setTimeout(60_000);
  const lap = await getSeededLapMeta(request, "f1-2025");
  const boundaries = page.waitForResponse((response) => response.url().includes("/api/track-boundaries/") && response.ok());
  await openAnalyseLap(page, lap, "f125");
  const payload = await (await boundaries).json() as BoundariesPayload;
  expect(payload.raceLineSource).not.toBe("game");
  const toggle = page.locator(LINE_BUTTON);
  await expect(toggle).toHaveCount(1);
  const modes: (string | null)[] = [];
  for (let step = 0; step < 4; step++) {
    modes.push(await toggle.getAttribute("data-racing-line-mode"));
    await toggle.click();
  }
  expect(modes).not.toContain("generated");
  expect(modes.slice(0, 2)).toEqual(["off", "track"]);
});
