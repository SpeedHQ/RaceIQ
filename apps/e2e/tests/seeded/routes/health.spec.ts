import { expect, test } from "@playwright/test";

import { SEEDED_GLOBAL_ROUTE_CASES, SEEDED_ROUTE_CASES, type SeededFeature } from "@raceiq/e2e-support/support/seeded/cases";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { assertHealthySeededRoute, gotoSeededRoute } from "@raceiq/e2e-support/support/route-health";

// These routes get the same health assertions in the landing, dashboard catalogue, cars and driver profile specs,
// which load them anyway.
const GLOBAL_PATHS_CHECKED_ELSEWHERE: Record<string, true> = {
  "/": true,
  "/overlays/dashboards": true,
  "/overlays/combo-1": true,
  "/overlays/combo-2": true,
};
const FEATURES_CHECKED_ELSEWHERE: Partial<Record<SeededFeature, true>> = { landing: true, cars: true, driver: true };

for (const route of SEEDED_GLOBAL_ROUTE_CASES.filter(({ path }) => !GLOBAL_PATHS_CHECKED_ELSEWHERE[path])) {
  test(`Global — ${route.label} (${route.path})`, async ({ page }) => {
    const browserErrors = collectBrowserErrors(page);
    await gotoSeededRoute(page, route.path);
    await assertHealthySeededRoute(page);
    expect(browserErrors.errors, `unexpected browser errors on ${route.path}`).toEqual([]);
  });
}

// One test per game: page/context setup dominated the per-route cost. Each route is a named step.
const ROUTE_CASES_BY_GAME = Map.groupBy(
  SEEDED_ROUTE_CASES.filter(({ feature }) => !FEATURES_CHECKED_ELSEWHERE[feature]),
  (route) => route.game.name,
);

for (const [gameName, routes] of ROUTE_CASES_BY_GAME) {
  test(`${gameName} — seeded routes`, async ({ page }) => {
    for (const route of routes) {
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
}
