import { expect, test } from "@playwright/test";
import { ingestNativeRun } from "./native-source";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

const wear: [number, number, number, number] = [0.002, 0.002, 0.002, 0.002];

test("a driver plans the race from the current stint and sees the plan live", async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-quick-plan"));
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await ingestNativeRun({ carId: 639, trackId: 5, pi: 800, initialFuel: 0.9, laps: Array.from({ length: 4 }, () => ({ fuelUsed: 0.03, wear })) }, runtime.udpPort);
    await page.goto(`${runtime.baseURL}/live`, { waitUntil: "domcontentloaded" });
    const liveUrl = page.url();
    await page.getByTestId("race-plan-controls").getByRole("button", { name: "Race plan", exact: true }).click();
    await page.getByTestId("generate-race-plan-trigger").click();
    const dialog = page.getByTestId("generate-race-plan-dialog");
    await expect(async () => {
      const checkAgain = dialog.getByRole("button", { name: "Check again", exact: true });
      if (await checkAgain.isVisible()) await checkAgain.click({ timeout: 2_000 });
      await expect(dialog.getByTestId("generation-readiness")).toHaveAttribute("data-ready", "true", { timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
    await dialog.getByLabel("Total laps").fill("30");
    await dialog.getByLabel("Total laps").blur();
    await dialog.getByTestId("quick-race-plan-compound").selectOption("sport");
    await dialog.getByTestId("quick-race-plan-generate").click();
    await expect(dialog.getByTestId("quick-race-plan-options")).toBeVisible({ timeout: 30_000 });
    await dialog.getByTestId("quick-race-plan-save").click();
    await expect(dialog).not.toBeAttached({ timeout: 30_000 });
    await expect(page.getByTestId("race-timeline")).toHaveAttribute("data-plan", /.+/, { timeout: 15_000 });
    expect(page.url()).toBe(liveUrl);
  } finally {
    await context.close();
    await runtime.stop();
  }
});
