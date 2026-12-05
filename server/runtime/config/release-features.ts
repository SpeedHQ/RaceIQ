import { releaseFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";

export const serverReleaseFeatures = releaseFeatureFlags({
  RACEIQ_FEATURE_F1_EXPERIMENTS: process.env.RACEIQ_FEATURE_F1_EXPERIMENTS,
});
