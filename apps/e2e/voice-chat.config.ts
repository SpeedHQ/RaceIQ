import { defineConfig } from "@playwright/test";

// Real-engine voice chat scenarios. Separate from the default suite: they need the speech
// models and Pocket TTS (hundreds of megabytes) and the compiled binary from `bun run build`.
// fallow-ignore-next-line unused-export -- Playwright loads the default export of the config file passed with --config
export default defineConfig({
  testDir: "./voice-chat",
  outputDir: "./test-results/voice-chat",
  globalSetup: "./voice-chat/support/setup.ts",
  workers: 1,
  fullyParallel: false,
  timeout: 240_000,
  expect: { timeout: 30_000 },
  reporter: [["list"]],
});
