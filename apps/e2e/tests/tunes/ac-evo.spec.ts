import { test, expect } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { completeOnboarding, resetTunes, waitForTunesList } from "@raceiq/e2e-support/support/tunes";

test("creates, edits and deletes a setup", async ({ page }) => {
  const browserErrors = collectBrowserErrors(page);
  await page.goto("/ac-evo/setups");
  await completeOnboarding(page);
  await resetTunes(page);
  try {
    await page.goto("/ac-evo/setups");
    await waitForTunesList(page);

    await page.getByRole("button", { name: /\+ New Setup/i }).click();
    const settings = page.getByRole("dialog", { name: "Settings" });
    await expect(settings).toBeVisible();
    // Software graphics on CI need seconds for the first picture of the car.
    await expect(page.locator('[data-testid="setup-car-stage"][data-ready]')).toBeVisible({ timeout: 30_000 });
    await page.getByLabel("Name").fill("E2E EVO Tune");
    await settings.getByRole("button", { name: "Close", exact: true }).click();

    const pressure = page.getByRole("spinbutton", { name: "Pressure, front left", exact: true });
    await pressure.fill("28");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await waitForTunesList(page);
    await page.getByRole("button", { name: /^yours$/i }).click();
    await page.getByText("E2E EVO Tune").first().click();
    await page.getByRole("button", { name: /^edit$/i }).click();
    await expect(pressure).toHaveValue("28");
    await page.getByTestId("setup-editor").getByRole("button", { name: "Settings", exact: true }).click();
    await settings.getByLabel("Name").fill("E2E EVO Edited");
    await settings.getByRole("button", { name: "Close", exact: true }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.waitForURL(/\/ac-evo\/setups\/?$/);
    await page.getByRole("button", { name: /^yours$/i }).click();

    await page.getByText("E2E EVO Edited").first().click();
    await page.getByRole("button", { name: /^delete$/i }).first().click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByText("E2E EVO Edited")).toHaveCount(0);
  } finally {
    await resetTunes(page);
  }
  expect(browserErrors.errors, "unexpected browser errors in AC EVO setups").toEqual([]);
});
