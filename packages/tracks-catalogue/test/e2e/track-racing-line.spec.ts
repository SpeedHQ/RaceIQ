import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

import { getSeededLapMeta } from "@raceiq/e2e-support/support/seeded/laps";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

const STORAGE_KEY = "track-detail-racing-line";
const TOGGLE = "[data-track-racing-line-toggle]";
const SOURCE_GAME = '[data-track-racing-line-source="game"]';
const SOURCE_GENERATED = '[data-track-racing-line-source="generated"]';
const ACC_BRANDS_HATCH_TRACK_ID = "2";
const READY_TIMEOUT = 60_000;

type BoundariesPayload = { raceLineSource: "game" | "generated" | null; generatedRaceLine: unknown[] | null };

async function accBrandsHatchLap(request: APIRequestContext): Promise<LapMeta> {
  const response = await request.get("/api/laps?gameId=acc");
  expect(response.ok(), "laps fixture response").toBe(true);
  const laps = (await response.json()) as LapMeta[];
  const lap = laps.find((candidate) => String(candidate.trackId) === ACC_BRANDS_HATCH_TRACK_ID);
  if (!lap) throw new Error(`Missing seeded ACC Brands Hatch lap (trackId ${ACC_BRANDS_HATCH_TRACK_ID})`);
  return lap;
}

async function openTrackDetail(page: Page, prefix: string, trackId: string): Promise<BoundariesPayload> {
  const boundaries = page.waitForResponse((response) => response.url().includes("/api/track-boundaries/") && response.ok());
  await page.goto(`/${prefix}/tracks/${trackId}`, { waitUntil: "domcontentloaded", timeout: READY_TIMEOUT });
  return await (await boundaries).json() as BoundariesPayload;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("track-racing-line-spec-reset")) return;
    sessionStorage.setItem("track-racing-line-spec-reset", "true");
    localStorage.removeItem("track-detail-racing-line");
  });
});

test("ACC track detail: racing line source switch persists and toggle hides the line", async ({ page, request }) => {
  test.setTimeout(120_000);
  const lap = await accBrandsHatchLap(request);
  const payload = await openTrackDetail(page, "acc", String(lap.trackId));
  expect(payload.raceLineSource).toBe("game");

  const toggle = page.locator(TOGGLE);
  await expect(toggle).toBeVisible({ timeout: READY_TIMEOUT });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(SOURCE_GAME)).toHaveAttribute("aria-pressed", "true");

  await page.locator(SOURCE_GENERATED).click();
  await expect(page.locator(SOURCE_GENERATED)).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(SOURCE_GAME)).toHaveAttribute("aria-pressed", "false");
  expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe("generated");

  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(SOURCE_GENERATED)).toHaveAttribute("aria-pressed", "true", { timeout: READY_TIMEOUT });

  await page.locator(TOGGLE).click();
  await expect(page.locator(TOGGLE)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(SOURCE_GAME)).toHaveCount(0);
  await expect(page.locator(SOURCE_GENERATED)).toHaveCount(0);
  expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe("off");
});

test("F1 track detail: generated-only line shows toggle without a source switch", async ({ page, request }) => {
  test.setTimeout(120_000);
  const lap = await getSeededLapMeta(request, "f1-2025");
  const payload = await openTrackDetail(page, "f125", String(lap.trackId));
  expect(payload.raceLineSource).toBe("generated");

  const toggle = page.locator(TOGGLE);
  await expect(toggle).toBeVisible({ timeout: READY_TIMEOUT });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(SOURCE_GAME)).toHaveCount(0);
  await expect(page.locator(SOURCE_GENERATED)).toHaveCount(0);
});
