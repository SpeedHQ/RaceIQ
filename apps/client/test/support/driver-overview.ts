import type { DriverProfileOverview, DriverTrait, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";

export function trait(id: DriverTraitId, current: number | null, previous: number | null = null, overrides: Partial<DriverTrait> = {}): DriverTrait {
  return {
    id,
    sampleUnit: "laps",
    current: { score: current, samples: current === null ? 0 : 20 },
    previous: { score: previous, samples: previous === null ? 0 : 20 },
    delta: current === null || previous === null ? null : current - previous,
    unavailableReason: current === null ? "not-enough-evidence" : null,
    topDetector: null,
    ...overrides,
  };
}

export const SIX_TRAITS = [trait("braking", 80, 84), trait("trail-braking", 75, 70), trait("throttle", 70, 70), trait("consistency", 65, 70), trait("tyre-management", 60, 70), trait("racecraft", 55, 70)];

export const NO_PACE: DriverProfileOverview["pace"] = {
  current: { paceLaps: 0, medianPacePct: null, cleanRate: null },
  previous: { paceLaps: 0, medianPacePct: null, cleanRate: null },
  paceDeltaPct: null, cleanRateDelta: null, paceDirection: "unavailable", weeks: [],
};

export function driverOverview(overrides: Partial<DriverProfileOverview> = {}): DriverProfileOverview {
  return {
    version: 1,
    gameId: "f1-2025",
    career: { laps: 1284, drivenSeconds: 7_500, distanceMeters: 6_410_000, distanceLaps: 1284, circuits: 18, sessions: 96, pendingSessions: 0 },
    windows: { current: { from: "2026-04-30T00:00:00.000Z", to: "2026-07-29T00:00:00.000Z" }, previous: { from: "2026-01-30T00:00:00.000Z", to: "2026-04-30T00:00:00.000Z" } },
    coverage: { eligibleLaps: 20, analysedLaps: 20, currentAnalysedLaps: 20 },
    traits: SIX_TRAITS,
    strength: "braking",
    next: "tyre-management",
    faults: [],
    pace: { ...NO_PACE, current: { paceLaps: 20, medianPacePct: 1.4, cleanRate: 0.9 } },
    ...overrides,
  };
}
