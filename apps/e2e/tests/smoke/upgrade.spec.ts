import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";

test("a database from an older release upgrades and keeps its sessions", async ({ page }, testInfo) => {
  const dataDir = testInfo.outputPath("test-data-upgrade");
  execFileSync("bun", [resolve(import.meta.dirname, "../../support/smoke/create-old-database.ts")], { env: { ...process.env, DATA_DIR: dataDir }, stdio: "inherit" });
  const server = await IsolatedServer.start(dataDir, { dashboardAccess: "older-release" });
  try {
    await page.goto(server.baseURL, { waitUntil: "domcontentloaded" });
    await page.getByRole("radio", { name: "Offline", exact: true }).check({ timeout: 30_000 });
    const protection = page.getByRole("group", { name: "Password protection", exact: true });
    await protection.getByRole("button", { name: "Continue without a password", exact: true }).click({ timeout: 30_000 });
    await page.getByRole("button", { name: "Next", exact: true }).click();
    await expect(protection).toHaveCount(0);

    await page.goto(`${server.baseURL}/fm23/sessions`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("2:09.500").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", { name: "2 laps", exact: true })).toBeVisible();
    const laps = await page.request.get(`${server.apiURL}/api/laps?gameId=fm-2023`);
    expect((await laps.json() as { lapTime: number }[]).map(({ lapTime }) => lapTime).sort()).toEqual([129.5, 131.25]);
  } finally {
    await server.stop();
  }
});
