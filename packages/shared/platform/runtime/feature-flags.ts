import { defaultFeatureFlags, type ReleaseFeatureFlags } from "./release-feature-flags";

// The browser has no process and starts with everything off until the server's flags load.
const awaitingServerFlags = typeof process === "undefined";
let current: ReleaseFeatureFlags = {
  ...defaultFeatureFlags(awaitingServerFlags),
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
