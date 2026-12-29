import { defineConfig } from "@playwright/test";
import { resolve } from "node:path";

const repoRoot = resolve(process.cwd());
const tsconfig = resolve(repoRoot, "apps/e2e/tsconfig.json");

// fallow-ignore-next-line unused-export -- Playwright loads the default export of the config file passed with --config
export default defineConfig({
  testDir: repoRoot,
  testMatch: [
    "packages/game-lmu/test/e2e/browser/compare/lmu-opponent-cold-load.spec.ts",
  ],
  tsconfig,
  grep: /\[E2\]/,
  outputDir: resolve(repoRoot, "apps/e2e/test-results/opponent-cold-load"),
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: "list",
  timeout: 20 * 60 * 1000,
  expect: { timeout: 60_000 },
  use: {
    browserName: "chromium",
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
});
