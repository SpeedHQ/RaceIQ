import { describe, expect, test } from "bun:test";
import { defaultFeatureFlags, isLiveEngineerSubsystemEnabled } from "@raceiq/shared/platform/runtime/release-feature-flags";

describe("release feature flags", () => {
  test("release defaults are off except Live Spotter and Race Engineer", () => {
    expect(defaultFeatureFlags(true)).toEqual({ f1Experiments: false, gameOverlays: false, gt7: false, liveSpotterEngineer: true, racePlanner: false });
  });

  test("development defaults are on", () => {
    expect(defaultFeatureFlags(false)).toEqual({ f1Experiments: true, gameOverlays: true, gt7: false, liveSpotterEngineer: true, racePlanner: true });
  });

  test("allows F1 opponent pace without enabling F1 positional spotter", () => {
    const flags = { f1Experiments: false, gameOverlays: false, gt7: false, liveSpotterEngineer: true, racePlanner: false } as const;
    expect(isLiveEngineerSubsystemEnabled(flags, "f1-2025", "opponent-pace")).toBe(true);
    expect(isLiveEngineerSubsystemEnabled(flags, "f1-2025", "live-spotter")).toBe(false);
  });
});
