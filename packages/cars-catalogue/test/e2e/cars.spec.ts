import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";

test("driven cars lead and the whole catalogue can be browsed by maker", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await page.goto("/fm23/cars", { waitUntil: "domcontentloaded" });
  const driven = page.getByRole("group", { name: "Cars you have driven, longest time first", exact: true }).getByRole("button");
  await expect(driven.first()).toHaveAttribute("aria-pressed", "true", { timeout: 20_000 });
  await expect(page.getByTestId("logbook-detail")).toContainText(/last driven/);

  const shelves = page.getByTestId("logbook-shelves");
  await expect(shelves.getByRole("heading", { name: "All cars by maker", exact: true })).toBeVisible();
  await shelves.getByRole("button", { expanded: false }).first().click();
  await expect(page.getByTestId("logbook-shelf").locator(":scope > div").first()).toBeVisible();
  expect(browserErrors.errors).toEqual([]);
});
