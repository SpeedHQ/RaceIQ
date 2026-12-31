import { featureFlags, setFeatureFlags } from "@raceiq/shared/platform/runtime/feature-flags";

setFeatureFlags({ ...featureFlags(), leaderboard: false });
