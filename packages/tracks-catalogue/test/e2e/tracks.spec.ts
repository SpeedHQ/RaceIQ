import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { SEEDED_GAME_CASES } from "@raceiq/e2e-support/support/seeded/cases";

const FORZA = SEEDED_GAME_CASES.find((game) => game.gameId === "fm-2023")!;

test("a driven track is found, opened and shows its laps", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await page.goto(`/${FORZA.prefix}/tracks`, { waitUntil: "domcontentloaded" });
  await page.getByRole("searchbox", { name: "Search tracks", exact: true }).fill(FORZA.trackName);
  await page.getByTestId(`logbook-film-${FORZA.trackId}`).click();
  await expect(page.getByTestId("logbook-detail").getByRole("heading", { name: FORZA.trackName, exact: true })).toBeVisible();

  await page.getByRole("link", { name: "Open track", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${FORZA.prefix}/tracks/${FORZA.trackId}/?$`));
  await expect(page.getByRole("tab", { name: "Info", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: /^Laps(?: \(\d+\))?$/ }).click();
  await expect(page.locator('tbody tr[data-testid^="track-lap-"]').first()).toBeVisible();
  expect(browserErrors.errors).toEqual([]);
});
