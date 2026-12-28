import { expect, test } from "@playwright/test";

import { SEEDED_ROUTE_CASES } from "@raceiq/e2e-support/support/seeded/cases";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { assertHealthySeededRoute, gotoSeededRoute } from "@raceiq/e2e-support/support/route-health";

const F1_ROUTES = SEEDED_ROUTE_CASES.filter(({ game }) => game.gameId === "f1-2025");

test("every F1 25 page opens", async ({ page }) => {
  for (const route of F1_ROUTES) {
    await test.step(`${route.label} (${route.path})`, async () => {
      const browserErrors = collectBrowserErrors(page);
      await gotoSeededRoute(page, route.path);
      if (route.expectedPath) {
        await expect(page).toHaveURL(new RegExp(`${route.expectedPath.replaceAll("/", "\\/")}\\/?$`));
      }
      await assertHealthySeededRoute(page, route.trackHeading);
      expect(browserErrors.errors, `unexpected browser errors on ${route.path}`).toEqual([]);
    });
  }
});
