import type { DriverTrait, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";

export const TRAIT_SAMPLES: Record<DriverTraitId, Pick<DriverTrait, "sampleUnit" | "minimum">> = {
  braking: { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  "trail-braking": { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  throttle: { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  consistency: { sampleUnit: "sessions", minimum: { score: 3, week: 1 } },
  "tyre-management": { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  racecraft: { sampleUnit: "races", minimum: { score: 5, week: 5 } },
};
