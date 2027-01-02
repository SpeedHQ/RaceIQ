import type { PlaywrightTestConfig } from "@playwright/test";
import { resolve } from "node:path";
import { featureProjects, seededAreaDirectories, seededAreaProjects, smokeProject } from "@raceiq/tooling/ci/e2e-project-inventory";
import type { E2ERuntime } from "@raceiq/e2e-support/config/runtime";

// Playwright discovers feature-package specs by directory; those packages are not dependencies of this workspace.
const repoRoot = resolve(import.meta.dirname, "..", "..", "..");

export function createProjects(runtime: E2ERuntime): NonNullable<PlaywrightTestConfig["projects"]> {
  const seededBaseURL = runtime.devServer
    ? `http://localhost:${runtime.seeded.clientPort}`
    : `http://127.0.0.1:${runtime.seeded.port}`;
  // The startup gate must wait on every worker's seeded server, not only its own.
  const seededServerURLs = runtime.seededLanes.map((lane) => runtime.devServer ? `http://localhost:${lane.clientPort}` : `http://127.0.0.1:${lane.port}`);
  const tunesBaseURL = `http://localhost:${runtime.devServer ? runtime.tunes.clientPort : runtime.tunes.port}`;

  const startupSpec = "setup/seeded-startup.spec.ts";

  return [
    {
      name: smokeProject,
      testMatch: "smoke/**/*.spec.ts",
      timeout: 60_000,
      // A retry would hide a flaky journey; the feature projects behind this one would then start on luck.
      retries: 0,
      use: { viewport: { width: 1440, height: 900 } },
    },
    {
      name: "tunes-setup",
      testMatch: startupSpec,
      workers: 1,
      use: { baseURL: tunesBaseURL, viewport: { width: 1440, height: 900 } },
    },
    {
      name: "tunes",
      dependencies: ["tunes-setup"],
      testMatch: "tunes/**/*.spec.ts",
      workers: 1,
      use: { baseURL: tunesBaseURL, viewport: { width: 1440, height: 900 } },
    },
    {
      name: "seeded-setup",
      testMatch: startupSpec,
      workers: 1,
      metadata: { serverURLs: seededServerURLs },
      use: { baseURL: seededBaseURL, viewport: { width: 1440, height: 900 } },
    },
    ...featureProjects.map((name) => ({
      name,
      testDir: resolve(repoRoot, "packages", name, "test/e2e"),
      // Its package also keeps backend and recording tests under `test/e2e`.
      ...(name === "game-lmu" ? { testMatch: "browser/**/*.spec.ts" } : {}),
      dependencies: ["seeded-setup"],
      // Each worker owns its seeded server; order-dependent files opt into `describe.configure({ mode: "serial" })`.
      fullyParallel: name !== "online",
      // Slowest measured test per project x4 (CI: 2 vCPU, one worker, tracing), at least 50s.
      timeout: { "tracks-catalogue": 60_000, "cars-catalogue": 60_000, "lap-replay": 140_000, "sessions-page": 60_000, "session-analyse": 200_000, setups: 120_000, overlays: 100_000, "game-lmu": 50_000, online: 140_000 }[name],
      use: { baseURL: seededBaseURL, viewport: { width: 1440, height: 900 } },
    })),
    ...["race-strategy", "paint-shop"].map((name) => ({
      name,
      testDir: resolve(repoRoot, "packages", name, "test/e2e"),
      fullyParallel: true,
      timeout: 240_000,
      expect: { timeout: 15_000 },
      use: { viewport: { width: 1440, height: 900 } },
    })),
    {
      name: "seeded-routes",
      dependencies: ["seeded-setup"],
      testMatch: "seeded/routes/**/*.spec.ts",
      fullyParallel: true,
      timeout: 120_000,
      use: { baseURL: seededBaseURL, viewport: { width: 1440, height: 900 } },
    },
    ...seededAreaProjects.map((name) => ({
      name,
      dependencies: ["seeded-setup"],
      testMatch: seededAreaDirectories[name].map((directory) => `seeded/${directory}/**/*.spec.ts`),
      fullyParallel: true,
      timeout: 100_000,
      use: { baseURL: seededBaseURL, viewport: { width: 1440, height: 900 } },
    })),
    {
      dependencies: ["seeded-routes", ...seededAreaProjects, ...featureProjects, "race-strategy", "paint-shop"],
      fullyParallel: true,
      name: "record-demo",
      testMatch: "recording/demo.spec.ts",
      timeout: 140_000,
      use: {
        baseURL: seededBaseURL,
        actionTimeout: 120_000,
        viewport: { width: 1920, height: 1080 },
        launchOptions: {
          args: ["--enable-gpu", "--enable-gpu-rasterization", "--enable-features=Vulkan,UseSkiaRenderer", "--ignore-gpu-blocklist", "--enable-webgl", "--disable-software-rasterizer"],
        },
      },
    },
  ];
}
