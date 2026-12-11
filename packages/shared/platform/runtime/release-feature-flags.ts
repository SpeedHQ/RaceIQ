export interface ReleaseFeatureFlags {
  readonly f1Experiments: boolean;
  readonly gameOverlays: boolean;
}

export interface ReleaseFeatureFlagEnvironment {
  readonly RACEIQ_FEATURE_F1_EXPERIMENTS: string | undefined;
  readonly RACEIQ_FEATURE_GAME_OVERLAYS: string | undefined;
}

function booleanFlag(name: keyof ReleaseFeatureFlagEnvironment, value: string | undefined): boolean {
  if (value === undefined) return false;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`Invalid ${name}: expected "true" or "false"`);
}

export function releaseFeatureFlags(env: ReleaseFeatureFlagEnvironment): ReleaseFeatureFlags {
  return {
    f1Experiments: booleanFlag("RACEIQ_FEATURE_F1_EXPERIMENTS", env.RACEIQ_FEATURE_F1_EXPERIMENTS),
    gameOverlays: booleanFlag("RACEIQ_FEATURE_GAME_OVERLAYS", env.RACEIQ_FEATURE_GAME_OVERLAYS),
  };
}
