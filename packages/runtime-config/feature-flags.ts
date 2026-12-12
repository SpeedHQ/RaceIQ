import { defaultFeatureFlags, type ReleaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";

export type { ReleaseFeatureFlags };

// Compiled builds define NODE_ENV="production", so release binaries cannot enable development-only features at runtime.
let current: ReleaseFeatureFlags = defaultFeatureFlags(process.env.NODE_ENV === "production");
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
