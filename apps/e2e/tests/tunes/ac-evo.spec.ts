import { test, expect } from "@playwright/test";
import { collectBrowserErrors } from "@raceiq/e2e-support/support/browser-errors";
import { completeOnboarding, resetTunes, waitForTunesList } from "@raceiq/e2e-support/support/tunes";

// AC Evo uses flat decoded settings and its own road/track categories.
test.describe("AC EVO tunes", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/ac-evo/setups");
    await completeOnboarding(page);
    await resetTunes(page);
  });
  test.afterEach(async ({ page }) => {
    await resetTunes(page);
  });

  test("create setup, preserve values through edit, duplicate, delete", async ({ page }) => {
    const browserErrors = collectBrowserErrors(page);
    try {
      await page.goto("/ac-evo/setups");
      await waitForTunesList(page);

      await page.getByRole("button", { name: /\+ New Setup/i }).click();
      const settings = page.getByRole("dialog", { name: "Settings" });
      await expect(page.getByTestId("setup-editor")).toBeVisible();
      await expect(settings).toBeVisible();
      // Software graphics on CI need seconds for the first picture of the car.
      await expect(page.locator('[data-testid="setup-car-stage"][data-ready]')).toBeVisible({ timeout: 30_000 });

      await page.getByLabel("Name").fill("E2E EVO Tune");
      await page.getByLabel("Description").fill("Playwright-created");

      // EVO-only category — confirms the dropdown isn't sharing ACC's list.
      await page.getByLabel("Category").click();
      await page.getByRole("listbox").getByRole("option", { name: "Track Day", exact: true }).click();

      await settings.getByRole("button", { name: "Close", exact: true }).click();

      const pressure = page.getByRole("spinbutton", { name: "Pressure, front left", exact: true });
      const toe = page.getByRole("spinbutton", { name: "Toe, rear", exact: true });
      await pressure.fill("28");
      await toe.fill("0");
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await waitForTunesList(page);
      await page.getByRole("button", { name: /^yours$/i }).click();
      await expect(page.getByText("E2E EVO Tune")).toBeVisible({ timeout: 10_000 });

      await page.getByText("E2E EVO Tune").first().click();
      await page.getByRole("button", { name: /^edit$/i }).click();
      await expect(page.getByTestId("setup-editor")).toContainText("E2E EVO Tune");
      await expect(pressure).toHaveValue("28");
      await expect(toe).toHaveValue("0");
      await page.getByTestId("setup-editor").getByRole("button", { name: "Settings", exact: true }).click();
      await settings.getByLabel("Name").fill("E2E EVO Edited");
      await settings.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await page.waitForURL(/\/ac-evo\/setups\/?$/);
      await page.getByRole("button", { name: /^yours$/i }).click();
      await expect(page.getByText("E2E EVO Edited")).toBeVisible();
      await expect(page.getByText("E2E EVO Tune")).toHaveCount(0);

      await page.getByText("E2E EVO Edited").first().click();
      await page
        .getByRole("button", { name: /duplicate/i })
        .first()
        .click();
      await expect(page.getByText("E2E EVO Edited (copy)")).toBeVisible({ timeout: 10_000 });

      await page.getByText("E2E EVO Edited (copy)").first().click();
      await page
        .getByRole("button", { name: /^delete$/i })
        .first()
        .click();
      await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
      await expect(page.getByText("E2E EVO Edited (copy)")).toHaveCount(0);
    } finally {
      await resetTunes(page);
    }
    expect(browserErrors.errors, "unexpected browser errors in AC EVO tune CRUD").toEqual([]);
  });

  test("import page renders empty state when Documents folder absent", async ({ page }) => {
    await page.goto("/ac-evo/setups/import");
    await expect(page.getByText(/could not find your ac evo setups folder/i)).toBeVisible({
      timeout: 10_000,
    });
  });
});
