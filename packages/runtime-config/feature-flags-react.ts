import { useSyncExternalStore } from "react";
import { featureFlags, subscribeFeatureFlags, type ReleaseFeatureFlags } from "./feature-flags";

export function useFeatureFlag<K extends keyof ReleaseFeatureFlags>(name: K): ReleaseFeatureFlags[K] {
  return useSyncExternalStore(subscribeFeatureFlags, () => featureFlags()[name]);
}
