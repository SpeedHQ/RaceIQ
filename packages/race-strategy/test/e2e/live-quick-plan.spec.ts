import { expect, test } from "@playwright/test";
import { ingestNativeRun } from "./native-source";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

const wear: [number, number, number, number] = [0.002, 0.002, 0.002, 0.002];

test("live quick plan explains missing data, then plans from the current stint without leaving the dashboard", async ({ browser }, testInfo) => {
  test.setTimeout(180_000);
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-live-quick-plan"));
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  try {
    await ingestNativeRun({ carId: 639, trackId: 5, pi: 800, laps: [] }, runtime.udpPort);
    await page.goto(`${runtime.baseURL}/live/pit`, { waitUntil: "domcontentloaded" });
    const liveUrl = page.url();
    await page.getByTestId("pit-estimate-live").getByRole("button", { name: "Choose race plan", exact: true }).click();
    await page.getByTestId("generate-race-plan-trigger").click();
    const dialog = page.getByTestId("generate-race-plan-dialog");
    const readiness = dialog.getByTestId("generation-readiness");
    await expect(readiness).toHaveAttribute("data-ready", "false");
    await expect(readiness).toContainText("Not enough data to plan this race yet.");
    await expect(dialog.getByTestId("readiness-fuel")).toHaveAttribute("data-ok", "false");
    await expect(dialog.getByTestId("quick-race-plan-generate")).toBeDisabled();

    await ingestNativeRun({ carId: 639, trackId: 5, pi: 800, firstLap: 1, initialFuel: 0.9, laps: Array.from({ length: 4 }, () => ({ fuelUsed: 0.03, wear })) }, runtime.udpPort);
    await expect(async () => {
      await dialog.getByRole("button", { name: "Check again", exact: true }).click({ timeout: 2_000 });
      await expect(readiness).toHaveAttribute("data-ready", "true", { timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
    await expect(readiness).toContainText("includes your current stint");

    await expect(dialog.getByTestId("quick-race-plan-rates")).toContainText("Fuel per lap");
    await expect(dialog.getByTestId("quick-race-plan-rates")).toContainText("Tire wear per lap");
    await expect(dialog.getByLabel("Fuel tank capacity")).toHaveValue("100");
    await dialog.getByLabel("Total laps").fill("30");
    await dialog.getByLabel("Total laps").blur();
    await dialog.getByTestId("quick-race-plan-generate").click();
    await expect(dialog.getByText("Choose the tires used for these laps.")).toBeVisible();
    await expect(dialog.getByTestId("quick-race-plan-options")).toHaveCount(0);
    await dialog.getByTestId("quick-race-plan-compound").selectOption("sport");
    await dialog.getByTestId("quick-race-plan-generate").click();
    await expect(dialog.getByTestId("quick-race-plan-options")).toBeVisible({ timeout: 30_000 });
    await dialog.getByTestId("quick-race-plan-save").click();
    await expect(dialog).not.toBeAttached({ timeout: 30_000 });
    expect(await runtime.databaseStatement("SELECT plan_id FROM active_race_plans WHERE game_id='fm-2023' AND car_id='639' AND track_id='5'")).toHaveLength(1);
    await expect(page.getByTestId("race-strategy-live")).toBeVisible({ timeout: 15_000 });
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).not.toBeAttached();
    await page.getByRole("button", { name: "Open strategy timeline", exact: true }).click();
    await page.getByRole("dialog").locator("summary").filter({ hasText: "Race plan" }).click();
    await expect(page.getByRole("dialog").getByTestId("race-strategy-summary")).toContainText("Sport");
    expect(page.url()).toBe(liveUrl);
  } finally {
    await context.close();
    await runtime.stop();
  }
});
