import { ROOT_DIR } from "@raceiq/backend-core/runtime/config/paths";
import { describe, expect, test } from "bun:test";
import { releaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { developmentReleaseFeatures } from "@raceiq/tooling-release/release/development-release-features";

function loadReleaseEnvironment(path: string) {
  const env = { ...process.env };
  delete env.RACEIQ_FEATURE_F1_EXPERIMENTS;
  const result = Bun.spawnSync({
    cmd: [
      "bun",
      `--env-file=${path}`,
      "-e",
      "process.stdout.write(JSON.stringify({ RACEIQ_FEATURE_F1_EXPERIMENTS: process.env.RACEIQ_FEATURE_F1_EXPERIMENTS }))",
    ],
    cwd: ROOT_DIR,
    env,
  });
  expect(result.exitCode).toBe(0);
  return JSON.parse(result.stdout.toString());
}

describe("release feature flags", () => {
  test("loads F1 experiments enabled from the committed development environment", () => {
    expect(releaseFeatureFlags(loadReleaseEnvironment(".env.development"))).toEqual({ f1Experiments: true });
  });

  test("loads F1 experiments disabled from the committed production environment", () => {
    expect(releaseFeatureFlags(loadReleaseEnvironment(".env.production"))).toEqual({ f1Experiments: false });
  });

  test("loads development flags for direct Bun tools", () => {
    expect(developmentReleaseFeatures).toEqual({ f1Experiments: true });
  });

  test("defaults a missing flag to disabled", () => {
    expect(releaseFeatureFlags({ RACEIQ_FEATURE_F1_EXPERIMENTS: undefined })).toEqual({ f1Experiments: false });
  });

  test("rejects a malformed flag with the variable name", () => {
    expect(() => releaseFeatureFlags({ RACEIQ_FEATURE_F1_EXPERIMENTS: "yes" })).toThrow("RACEIQ_FEATURE_F1_EXPERIMENTS");
  });
});
