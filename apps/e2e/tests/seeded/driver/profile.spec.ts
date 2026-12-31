import { type APIRequestContext, expect, test } from "@playwright/test";
import type { DriverProfileOverview } from "@raceiq/shared/racing/driver-profile/overview";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { assertHealthySeededRoute } from "@raceiq/e2e-support/support/route-health";

async function fetchOverview(request: APIRequestContext): Promise<DriverProfileOverview> {
  const response = await request.get("/api/drivers/profile/overview", { headers: { "X-Game-Id": "fm-2023" } });
  expect(response.ok()).toBe(true);
  return (await response.json()) as DriverProfileOverview;
}

test("a driver reads their profile and opens their laps", async ({ page, request }) => {
  const browserErrors = collectBrowserErrors(page);
  await expect.poll(async () => (await fetchOverview(request)).career.pendingSessions, { timeout: 30_000 }).toBe(0);
  const { career } = await fetchOverview(request);

  await page.goto("/fm23/driver", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("heading", { name: "Driver Profile" })).toBeVisible();
  await assertHealthySeededRoute(page);
  const lapsRecorded = page.getByRole("region", { name: "Career record" }).locator("dl > div").filter({ has: page.getByText("laps recorded", { exact: true }) });
  await expect(lapsRecorded.locator("dd")).toHaveText(career.laps.toLocaleString("en-US"));
  await expect(page.getByRole("heading", { name: "Style fingerprint" })).toBeVisible();

  await page.getByRole("button", { name: "Details" }).click();
  const details = page.getByRole("dialog", { name: "Details" });
  await expect(details.getByRole("heading", { name: "Run history" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await page.getByRole("button", { name: /^All .+ laps$/ }).click();
  await expect(page).toHaveURL(/\/fm23\/sessions(?:\?.*)?$/);
  expect(browserErrors.errors, "unexpected Driver browser errors").toEqual([]);
});
