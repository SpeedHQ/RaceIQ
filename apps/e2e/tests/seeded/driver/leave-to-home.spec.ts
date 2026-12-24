import { expect, test } from "@playwright/test";

import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

test("Leaving a game page for Home while auth is pending keeps the game page alive", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await page.goto("/fm23/driver", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("main")).toBeVisible();

  const { promise: authHeld, resolve: releaseAuth } = Promise.withResolvers<void>();
  await page.route("**/api/auth/status", async (route) => {
    await authHeld;
    await route.continue();
  });
  try {
    await page.getByRole("link", { name: "Home", exact: true }).first().click();
    await expect(page).toHaveURL(/\/$/);
    await page.waitForTimeout(500);
    releaseAuth();
    await expect(page.getByRole("main")).toBeVisible();
  } finally {
    releaseAuth();
    await page.unroute("**/api/auth/status");
  }
  expect(browserErrors.errors.filter((error) => error.includes("useRequiredGameId")), "game page lost its game context during navigation").toEqual([]);
});
