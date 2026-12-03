import { defineConfig, devices } from "@playwright/test";
import { createProjects } from "./config/projects";
import { runtime } from "./config/runtime";
import { createWebServers } from "./config/web-servers";

export default defineConfig({
  testDir: "tests",
  outputDir: "./test-results",
  globalSetup: "./support/server/prepare-startup-recordings.ts",
  fullyParallel: runtime.parallelScreenshotRun,
  workers: runtime.parallelScreenshotRun ? runtime.screenshotWorkers : runtime.testWorkers,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  timeout: 50_000,
  expect: { timeout: 10_000 },
  snapshotPathTemplate: "{projectDir}/../../artifacts/pr-330/{arg}{ext}",
  use: {
    ...devices["Desktop Chrome"],
    ignoreHTTPSErrors: true,
    colorScheme: "dark",
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
    trace: "retain-on-failure",
  },
  projects: createProjects(runtime),
  webServer: createWebServers(runtime),
});
