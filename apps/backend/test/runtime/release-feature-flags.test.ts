import { describe, expect, test } from "bun:test";
import { defaultFeatureFlags, isLiveEngineerSubsystemEnabled } from "@raceiq/shared/platform/runtime/release-feature-flags";

describe("release feature flags", () => {
  test("release defaults are off", () => {
    expect(defaultFeatureFlags(true)).toEqual({ f1Experiments: false, gameOverlays: false, gt7: false, liveSpotterEngineer: false, liveSpotterEngineerGameIds: [] });
  });

  test("development defaults are on for ACC", () => {
    expect(defaultFeatureFlags(false)).toEqual({ f1Experiments: true, gameOverlays: true, gt7: false, liveSpotterEngineer: true, liveSpotterEngineerGameIds: ["acc"] });
  });

  test("allows F1 opponent pace without enabling F1 positional spotter", () => {
    const flags = { f1Experiments: false, gameOverlays: false, gt7: false, liveSpotterEngineer: true, liveSpotterEngineerGameIds: ["f1-2025"] } as const;
    expect(isLiveEngineerSubsystemEnabled(flags, "f1-2025", "opponent-pace")).toBe(true);
    expect(isLiveEngineerSubsystemEnabled(flags, "f1-2025", "live-spotter")).toBe(false);
  });
});
