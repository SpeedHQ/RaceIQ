import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

import { openDriverOverviewSeed } from "../../../support/driver-overview-seed";
import { card } from "./helpers";

const failure = { status: 500, contentType: "application/json", body: JSON.stringify({ error: "seeded failure" }) };

test("E7 overview and analysis failures stay in their section and retry", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  const seed = openDriverOverviewSeed("f1-2025");
  try {
    seed.isolate();
    seed.addSession({ daysAgo: 2, laps: [{ findings: null }, { findings: null }] });
    await page.route("**/api/drivers/profile/overview", (route) => route.fulfill(failure));
    await page.goto("/f125/driver", { waitUntil: "domcontentloaded" });

    const alert = page.getByRole("alert").filter({ hasText: "Could not load your overview." });
    await expect(alert).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: /^All .+ laps$/ })).toBeEnabled();
    await page.getByRole("button", { name: "Details" }).click();
    await expect(page.getByRole("heading", { name: "Run history" })).toBeVisible();

    await page.unroute("**/api/drivers/profile/overview");
    await alert.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("region", { name: "Career record" })).toBeVisible();

    await page.route("**/api/lap-insights/backfill", (route) => route.fulfill(failure));
    const analyse = page.getByRole("button", { name: "Analyse remaining laps" });
    await analyse.click();
    const stopped = card(page, "Style fingerprint").getByRole("alert");
    await expect(stopped).toContainText("Lap analysis stopped.");
    await expect(page.getByRole("region", { name: "Career record" })).toBeVisible();

    await page.unroute("**/api/lap-insights/backfill");
    let pages = 0;
    await page.route("**/api/lap-insights/backfill", (route) =>
      route.fulfill({ json: pages++ === 0 ? { processed: 1, errors: 1, nextAfterLapId: 1 } : { processed: 1, errors: 0, nextAfterLapId: null } }),
    );
    await analyse.click();
    await expect.poll(() => pages).toBe(2);
    await expect(analyse).toBeEnabled();
    await expect(stopped).toContainText("Lap analysis stopped.");

    await page.unroute("**/api/lap-insights/backfill");
    const completed = page.waitForResponse("**/api/lap-insights/backfill");
    await analyse.click();
    expect((await completed).ok()).toBe(true);
    await expect(stopped).toHaveCount(0);
  } finally {
    seed.restore();
  }
  expect(
    browserErrors.errors.filter((error) => !error.includes("status of 500") && !/^http 500: .*\/api\/(drivers\/profile\/overview|lap-insights\/backfill)/.test(error)),
    "unexpected browser errors in Driver error state",
  ).toEqual([]);
});

test("E12 Details shows measurements and keeps its failure inside", async ({ page }) => {
  await page.goto("/f125/driver", { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Details" }).click();
  for (const name of ["Driving style", "Data caveats", "Run history"]) {
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  }

  await page.route((url) => url.pathname === "/api/drivers/profile", (route) => route.fulfill(failure));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: "Details" }).click();
  await expect(page.getByRole("alert")).toHaveText(/Could not load details\./, { timeout: 30_000 });
  await expect(page.getByRole("region", { name: "Career record" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Run history" })).toBeVisible();
});
