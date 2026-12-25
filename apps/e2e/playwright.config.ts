import { defineConfig, devices } from "@playwright/test";
import { createProjects } from "./config/projects";
import { runtime } from "@raceiq/e2e-support/config/runtime";
import { createWebServers } from "./config/web-servers";
// Stall guard: CI shards run on 2 vCPU with one worker and tracing, so they get a larger budget (30 min job limit).
// Smoke must stay a quick first answer, so its own budget is four minutes.
const globalTimeout = Number(process.env.PW_GLOBAL_TIMEOUT_MS ?? (runtime.serverSet === "smoke" ? 4 * 60_000 : process.env.CI ? 25 * 60_000 : 15 * 60_000));

export default defineConfig({
  testDir: "tests",
  outputDir: "./test-results",
  globalTimeout,
  globalSetup: "./support/server/prepare-startup-recordings.ts",
  fullyParallel: runtime.parallelScreenshotRun,
  workers: runtime.parallelScreenshotRun ? runtime.screenshotWorkers : runtime.testWorkers,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["github"], ["json", { outputFile: process.env.E2E_REPORT_FILE ?? "./test-results/e2e-report.json" }]] : "list",
  timeout: 50_000,
  expect: { timeout: 10_000 },
  use: {
    ...devices["Desktop Chrome"],
    ignoreHTTPSErrors: true,
    colorScheme: "dark",
    actionTimeout: 10_000,
    navigationTimeout: 30_000,
    // Recording a trace for every test costs ~25% of local wall time; CI keeps failure traces,
    // local runs opt in with PW_TRACE=retain-on-failure when debugging a failure.
    trace: (process.env.PW_TRACE as "retain-on-failure" | "on" | "off" | undefined) ?? (process.env.CI ? "retain-on-failure" : "off"),
  },
  projects: createProjects(runtime),
  webServer: createWebServers(runtime),
});
