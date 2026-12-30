import { defaultFeatureFlags, type ReleaseFeatureFlags } from "./release-feature-flags";

// Desktop builds take RACEIQ_RELEASE_BUILD from .env.production, so dev servers and other compiled builds keep in-progress
// features on. The browser has no process and starts with everything off until the server's flags load.
const releaseBuild = typeof process === "undefined" || process.env.RACEIQ_RELEASE_BUILD === "1";
let current: ReleaseFeatureFlags = {
  ...defaultFeatureFlags(releaseBuild),
  gt7: typeof process !== "undefined" && process.env.RACEIQ_ENABLE_GT7 === "1",
};
const listeners = new Set<() => void>();

export function featureFlags(): ReleaseFeatureFlags {
  return current;
}

export function setFeatureFlags(flags: ReleaseFeatureFlags): void {
  current = flags;
  for (const listener of listeners) listener();
}

export function subscribeFeatureFlags(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
