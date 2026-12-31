import { describe, expect, test } from "bun:test";
import { defaultFeatureFlags, isLiveEngineerSubsystemEnabled } from "@raceiq/shared/platform/runtime/release-feature-flags";

describe("release feature flags", () => {
  test("release defaults are off except the Leaderboard, Live Spotter and Race Engineer", () => {
    expect(defaultFeatureFlags(true)).toEqual({ experimentOverlayActions: false, f1Experiments: false, gameOverlays: false, gt7: false, leaderboard: true, liveSpotterEngineer: true, racePlanner: false, raceRoom: false });
  });

  test("development defaults are on", () => {
    expect(defaultFeatureFlags(false)).toEqual({ experimentOverlayActions: true, f1Experiments: true, gameOverlays: true, gt7: false, leaderboard: true, liveSpotterEngineer: true, racePlanner: true, raceRoom: true });
  });

  test("allows F1 opponent pace without enabling F1 positional spotter", () => {
    const flags = { experimentOverlayActions: false, f1Experiments: false, gameOverlays: false, gt7: false, leaderboard: false, liveSpotterEngineer: true, racePlanner: false, raceRoom: false } as const;
    expect(isLiveEngineerSubsystemEnabled(flags, "f1-2025", "opponent-pace")).toBe(true);
    expect(isLiveEngineerSubsystemEnabled(flags, "f1-2025", "live-spotter")).toBe(false);
  });
});
