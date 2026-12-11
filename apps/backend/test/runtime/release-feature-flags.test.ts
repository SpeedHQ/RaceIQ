import { ROOT_DIR } from "@raceiq/runtime-config/paths";
import { describe, expect, test } from "bun:test";
import { isLiveEngineerSubsystemEnabled, releaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { developmentReleaseFeatures } from "@raceiq/tooling-release/release/development-release-features";

function loadReleaseEnvironment(path: string) {
  const env = { ...process.env };
  delete env.RACEIQ_FEATURE_F1_EXPERIMENTS;
  delete env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER;
  delete env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS;
  const result = Bun.spawnSync({
    cmd: [
      "bun",
      `--env-file=${path}`,
      "-e",
      'process.stdout.write(JSON.stringify({ RACEIQ_FEATURE_F1_EXPERIMENTS: process.env.RACEIQ_FEATURE_F1_EXPERIMENTS, RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER: process.env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER, RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS: process.env.RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS }))',
    ],
    cwd: ROOT_DIR,
    env,
  });
  expect(result.exitCode).toBe(0);
  return JSON.parse(result.stdout.toString());
}

describe("release feature flags", () => {
  const developmentEnv = {
    RACEIQ_FEATURE_F1_EXPERIMENTS: "true",
    RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER: "true",
    RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS: " acc, acc ",
  };

  test("parses strict boolean and trimmed deduplicated game CSV", () => {
    expect(releaseFeatureFlags(developmentEnv)).toEqual({
      f1Experiments: true,
      liveSpotterEngineer: true,
      liveSpotterEngineerGameIds: ["acc"],
    });
  });

  test("rejects non-boolean spotter flag and unsupported game IDs", () => {
    expect(() => releaseFeatureFlags({ ...developmentEnv, RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER: "yes" })).toThrow("RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER");
    expect(() => releaseFeatureFlags({ ...developmentEnv, RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS: "not-a-game" })).toThrow("RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS");
  });

  test("allows F1 opponent pace without enabling F1 positional spotter", () => {
    const flags = releaseFeatureFlags({ ...developmentEnv, RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS: "f1-2025" });
    expect(isLiveEngineerSubsystemEnabled(flags, "f1-2025", "opponent-pace")).toBe(true);
    expect(isLiveEngineerSubsystemEnabled(flags, "f1-2025", "live-spotter")).toBe(false);
  });

  test("loads development flags from the committed development environment", () => {
    expect(releaseFeatureFlags(loadReleaseEnvironment(".env.development"))).toEqual({
      f1Experiments: true,
      liveSpotterEngineer: true,
      liveSpotterEngineerGameIds: ["acc"],
    });
  });

  test("loads production rollout flags from the committed production environment", () => {
    expect(releaseFeatureFlags(loadReleaseEnvironment(".env.production"))).toEqual({
      f1Experiments: false,
      liveSpotterEngineer: false,
      liveSpotterEngineerGameIds: ["acc"],
    });
  });

  test("loads development flags for direct Bun tools", () => {
    expect(developmentReleaseFeatures).toEqual({
      f1Experiments: true,
      liveSpotterEngineer: true,
      liveSpotterEngineerGameIds: ["acc"],
    });
  });

  test("defaults missing flags to disabled", () => {
    expect(
      releaseFeatureFlags({
        RACEIQ_FEATURE_F1_EXPERIMENTS: undefined,
        RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER: undefined,
        RACEIQ_FEATURE_LIVE_SPOTTER_ENGINEER_GAME_IDS: undefined,
      }),
    ).toEqual({ f1Experiments: false, liveSpotterEngineer: false, liveSpotterEngineerGameIds: [] });
  });

  test("rejects a malformed flag with the variable name", () => {
    expect(() => releaseFeatureFlags({ RACEIQ_FEATURE_F1_EXPERIMENTS: "yes" })).toThrow("RACEIQ_FEATURE_F1_EXPERIMENTS");
  });
});
