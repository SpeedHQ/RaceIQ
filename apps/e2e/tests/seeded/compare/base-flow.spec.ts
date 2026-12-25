import { expect, test } from "@playwright/test";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { findTrackCarPairWithTwoLaps, getSeededLaps, lapOptionLabel } from "@raceiq/e2e-support/compare/helpers";

const fm23 = SEEDED_GAME_CASES.find((game) => game.gameId === "fm-2023");
if (!fm23) throw new Error("fm-2023 seeded case missing");


test("Compare restores bookmarked cursor on cached SPA navigation and resets it on lap selection", async ({ page, request }) => {
  const laps = await getSeededLaps(request, fm23.gameId);
  const pair = findTrackCarPairWithTwoLaps(laps);
  if (!pair) throw new Error(`No valid seeded lap pair for ${fm23.name}`);

  const query = new URLSearchParams({
    track: pair.trackId,
    carA: pair.carId,
    carB: pair.carId,
    lapA: String(pair.lapA.id),
    lapB: String(pair.lapB.id),
    cursor: "10",
    view: "compare",
  });
  await page.addInitScript(() => {
    const arc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function (...args) {
      const radii = (window as typeof window & { __compareMarkerRadii?: number[] }).__compareMarkerRadii ??= [];
      radii.push(args[2]!);
      return arc.apply(this, args);
    };
  });

  await page.goto(`/${fm23.prefix}/compare?${query}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("lap-compare-workspace")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("#compare-tab-compare")).toBeVisible();
  const map = page.locator("#compare-body-compare > div").first().locator("canvas");
  await expect(map).toHaveCount(2);
  await expect.poll(() => page.evaluate(() => {
    const radii = (window as typeof window & { __compareMarkerRadii?: number[] }).__compareMarkerRadii ?? [];
    return radii.includes(5) && radii.includes(7);
  })).toBe(true);

  await page.evaluate(() => {
    (window as typeof window & { __compareMarkerRadii?: number[] }).__compareMarkerRadii = [];
  });
  // Leave and return through the router; React Query cache survives component remount.
  await page.getByRole("link", { name: "Home", exact: true }).first().click();
  await expect.poll(() => new URL(page.url()).pathname).toBe("/");
  await expect(page.getByTestId("lap-compare-workspace")).toHaveCount(0);
  await page.goBack({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("lap-compare-workspace")).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => page.evaluate(() => {
    const radii = (window as typeof window & { __compareMarkerRadii?: number[] }).__compareMarkerRadii ?? [];
    return radii.includes(5) && radii.includes(7);
  })).toBe(true);
  await expect.poll(() => new URL(page.url()).searchParams.get("cursor")).toBe("10");

  const lapA = page.getByRole("combobox", { name: "Lap A", exact: true });
  await lapA.click();
  const listboxId = await lapA.getAttribute("aria-controls");
  expect(listboxId).not.toBeNull();
  await page.locator(`[id="${listboxId}"]`).getByRole("option", { name: lapOptionLabel(pair.lapB), exact: true }).click();
  await expect.poll(() => new URL(page.url()).searchParams.get("cursor")).toBeNull();
});
