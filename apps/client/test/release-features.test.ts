import { describe, expect, test } from "bun:test";
import { clientReleaseFeatures, loadClientReleaseFeatures } from "../src/lib/release-features";

const flags = {
  f1Experiments: true,
  liveSpotterEngineer: true,
  liveSpotterEngineerGameIds: ["acc", "iracing"],
};

describe("release feature bootstrap", () => {
  test("loads all flags from public authentication status before login", async () => {
    const result = await loadClientReleaseFeatures(async () => Response.json({ authenticated: false, features: flags }));
    expect(result).toEqual(flags);
    expect(clientReleaseFeatures).toEqual(flags);
  });

  test("rejects unavailable or malformed status so bootstrap can retry", async () => {
    const previous = { ...clientReleaseFeatures, liveSpotterEngineerGameIds: [...clientReleaseFeatures.liveSpotterEngineerGameIds] };
    const unavailable = (async () => new Response(null, { status: 503 }));
    await expect(loadClientReleaseFeatures(unavailable)).rejects.toThrow("503");
    const malformed = (async () => Response.json({ features: { ...flags, liveSpotterEngineerGameIds: null } }));
    await expect(loadClientReleaseFeatures(malformed)).rejects.toThrow("invalid shape");
    expect(clientReleaseFeatures).toEqual(previous);
  });
});
