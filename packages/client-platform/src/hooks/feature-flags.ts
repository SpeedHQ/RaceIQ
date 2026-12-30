import { useSyncExternalStore } from "react";
import { featureFlags, subscribeFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import type { ReleaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";

export function useFeatureFlag<K extends keyof ReleaseFeatureFlags>(name: K): ReleaseFeatureFlags[K] {
  const read = () => featureFlags()[name];
  return useSyncExternalStore(subscribeFeatureFlags, read, read);
}
