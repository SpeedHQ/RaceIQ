import { devices, defineConfig } from "@playwright/test";
import { runtime } from "@raceiq/e2e-support/config/runtime";
import { createWebServers } from "./config/web-servers";

export default defineConfig({
  testDir: "ui-screenshots",
  testMatch: "marketing.spec.ts",
  outputDir: "./test-results/marketing-screenshots",
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  timeout: 50_000,
  expect: { timeout: 10_000 },
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1920, height: 1080 },
    baseURL: process.env.MARKETING_BASE_URL ?? `http://localhost:${runtime.devServer ? runtime.seeded.clientPort : runtime.seeded.port}`,
    ignoreHTTPSErrors: true,
    colorScheme: "dark",
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
  },
  webServer: createWebServers(runtime),
});
