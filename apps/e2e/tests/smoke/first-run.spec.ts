import { expect, test } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

test("a new driver finishes the setup wizard and reaches the home page", async ({ page }, testInfo) => {
  const server = await IsolatedServer.start(testInfo.outputPath("test-data-first-run"), { dashboardAccess: "new-install", onboardingComplete: false });
  try {
    // The optional 3D demo needs a GPU; the wizard does not.
    await page.route("**/demo-lap.json.gz", (route) => route.fulfill({ json: { frames: [] } }));
    const browserErrors = collectBrowserErrors(page);
    await page.goto(server.baseURL, { waitUntil: "domcontentloaded" });

    await page.getByRole("button", { name: "Get Started" }).click({ timeout: 30_000 });
    await page.getByRole("radio", { name: "Offline", exact: true }).check();
    await page.getByRole("group", { name: "Password protection", exact: true }).getByRole("button", { name: "Continue without a password" }).click();
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.getByLabel("Driver name").fill("Smoke Driver");
    for (const heading of ["What's your name?", "Choose the steering wheel displayed during live telemetry.", "Units", "Sound", "Optional Race Engineer voice package", "Launch on Login", "Automatic recording", "Storage", "You're all set!"]) {
      await expect(page.getByRole("heading", { name: heading })).toBeVisible();
      await page.getByRole("button", { name: /^(Next|Skip for now)$/ }).click();
    }

    await expect(page.getByRole("heading", { name: "Latest Activity" })).toBeVisible();
    const settings = await page.request.get(`${server.apiURL}/api/settings`);
    expect(await settings.json()).toMatchObject({ driverName: "Smoke Driver", onboardingComplete: true });
    expect(browserErrors.errors, "unexpected browser errors in the wizard").toEqual([]);
  } finally {
    await server.stop();
  }
});
