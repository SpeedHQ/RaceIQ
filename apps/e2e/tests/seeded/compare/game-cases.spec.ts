import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { findTrackCarPairWithTwoLaps, getFirstSeededLap, getSeededLaps, lapOptionLabel } from "@raceiq/e2e-support/compare/helpers";

// Forza opens this same view with the same browser-error check in packages/lap-replay/test/e2e/compare/spectate.spec.ts.
for (const game of SEEDED_GAME_CASES.filter(({ gameId }) => gameId !== "fm-2023")) {
  test(`${game.name} compare supports seeded pair when available`, async ({ page, request }) => {
    const browserErrors = collectBrowserErrors(page);
    const laps = await getSeededLaps(request, game.gameId);
    const pair = findTrackCarPairWithTwoLaps(laps);
    if (!pair) {
      test.skip(true, `No seeded same-track same-car valid pair for ${game.name}`);
      return;
    }

    await page.goto(`/${game.prefix}/compare?track=${encodeURIComponent(pair.trackId)}&carA=${encodeURIComponent(pair.carId)}&carB=${encodeURIComponent(pair.carId)}&lapA=${pair.lapA.id}&lapB=${pair.lapB.id}`, { waitUntil: "domcontentloaded" });

    await expect(page.getByTestId("lap-compare-workspace")).toBeVisible({ timeout: 30_000 });
    expect(browserErrors.errors, `no compare route errors for ${game.name}`).toEqual([]);
  });
}

test("Compare ignores a stale URL lap, shows the incomplete selection state, then compares after picking another F1 lap", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  const f1 = SEEDED_GAME_CASES.find((game) => game.gameId === "f1-2025")!;
  const fm = SEEDED_GAME_CASES.find((game) => game.gameId === "fm-2023")!;
  const laps = await getSeededLaps(request, f1.gameId);
  const f1Lap = getFirstSeededLap(laps)!;
  const nextLap = laps.find((lap) => lap.id !== f1Lap.id && lap.trackId === f1Lap.trackId && lap.carId === f1Lap.carId)!;
  const staleLap = getFirstSeededLap(await getSeededLaps(request, fm.gameId))!;
  const alignmentRequests: number[][] = [];
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/laps/aligned-telemetry")) return;
    const body: unknown = req.postDataJSON();
    if (body && typeof body === "object" && "ids" in body && Array.isArray(body.ids)) alignmentRequests.push(body.ids);
  });

  await page.goto(`/${f1.prefix}/compare?track=${encodeURIComponent(f1Lap.trackId)}&carA=${encodeURIComponent(f1Lap.carId)}&carB=${encodeURIComponent(f1Lap.carId)}&lapA=${staleLap.id}&lapB=${f1Lap.id}&view=compare`);
  await expect(page.getByTestId("lap-compare-workspace").getByText("Select two laps above to compare")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Lap A", exact: true })).toHaveValue("");
  expect(alignmentRequests).toEqual([]);
  const lapA = page.getByRole("combobox", { name: "Lap A", exact: true });
  await lapA.click();
  const listbox = await lapA.getAttribute("aria-controls");
  await page.locator(`[id="${listbox}"]`).getByRole("option", { name: lapOptionLabel(nextLap), exact: true }).click();
  await expect(page.getByTestId("compare-time-delta")).toBeVisible();
  expect(browserErrors.errors, "no route errors in F1 incomplete compare state").toEqual([]);
});
