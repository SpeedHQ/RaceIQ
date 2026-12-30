import { expect, test } from "@playwright/test";
import { completeOnboarding } from "@raceiq/e2e-support/support/tunes";

test("an experiment started from a setup opens with that setup as its head version", async ({ page }) => {
  await page.goto("/");
  await completeOnboarding(page);

  const created = await page.request.post("/api/experiments", {
    data: {
      gameId: "acc",
      name: "E2E setup-seeded experiment",
      carName: "e2e-car",
      trackName: "e2e-track",
      baseSetupPath: "fixtures/e2e-base.json",
      focus: "car",
    },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: number };

  await page.goto(`/acc/experiments/${id}`);
  await expect(page.getByRole("heading", { name: "v1", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Setup", exact: true }).and(page.locator('[aria-pressed="true"]'))).toBeVisible();
  await expect(page.getByRole("button", { name: "Testing now", exact: true })).toBeDisabled();
});
