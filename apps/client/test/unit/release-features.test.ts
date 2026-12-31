import { afterEach, describe, expect, test } from "bun:test";
import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { loadClientReleaseFeatures } from "../../src/lib/release-features";

const flags = {
  experimentOverlayActions: true, f1Experiments: true,
  gameOverlays: true,
  gt7: true,
  leaderboard: true,
  liveSpotterEngineer: true,
  racePlanner: true,
  raceRoom: true,
} as const;

const original = featureFlags();

afterEach(() => setFeatureFlags(original));

describe("release feature bootstrap", () => {
  test("loads all flags from public authentication status before login", async () => {
    setFeatureFlags({ experimentOverlayActions: false, f1Experiments: false, gameOverlays: false, gt7: false, leaderboard: false, liveSpotterEngineer: false, racePlanner: false, raceRoom: false });
    const result = await loadClientReleaseFeatures(async () => Response.json({ authenticated: false, features: flags }));
    expect(result).toEqual(flags);
    expect(featureFlags()).toEqual(flags);
  });

  test("rejects unavailable or malformed status so bootstrap can retry", async () => {
    const previous = { ...featureFlags() };
    const unavailable = (async () => new Response(null, { status: 503 }));
    await expect(loadClientReleaseFeatures(unavailable)).rejects.toThrow("503");
    const malformed = (async () => Response.json({ features: { ...flags, racePlanner: null } }));
    await expect(loadClientReleaseFeatures(malformed)).rejects.toThrow("invalid shape");
    expect(featureFlags()).toEqual(previous);
  });
});
