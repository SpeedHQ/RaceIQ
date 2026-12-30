import type { DriverCornerAnalysis, DriverCornerBuildStatus, DriverTurn } from "@raceiq/shared/racing/driver-profile/corners";
import type { DriverFindingId, DriverProfileOverview, DriverTrait, DriverTraitFinding, DriverTraitId } from "@raceiq/shared/racing/driver-profile/overview";

type CountFinding = Extract<DriverTraitFinding, { kind: "count" }>;

const FIRST_WEEK = Date.parse("2026-01-28T00:00:00.000Z");
const WEEK_MS = 7 * 86_400_000;
const WEEK_STARTS = Array.from({ length: 26 }, (_, index) => new Date(FIRST_WEEK + index * WEEK_MS).toISOString());

/** 26 weeks without a score, except the given ones by position. */
export const traitWeeks = (scores: Record<number, number> = {}): DriverTrait["weeks"] =>
  WEEK_STARTS.map((from, index) => ({ from, score: scores[index] ?? null, samples: index in scores ? 10 : 0 }));

export function finding(id: DriverFindingId, affected: number, checked: number, overrides: Partial<CountFinding> = {}): CountFinding {
  return {
    id, kind: "count", unit: "laps", affectsScore: true, judged: true, current: { affected, checked }, previous: null,
    medianTimeLossS: null, stint: null, example: { sessionId: 212, lapId: 4821 }, ...overrides,
  };
}

const UNITS: Record<DriverTraitId, Pick<DriverTrait, "sampleUnit" | "minimum">> = {
  braking: { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  "trail-braking": { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  throttle: { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  consistency: { sampleUnit: "sessions", minimum: { score: 3, week: 1 } },
  "tyre-management": { sampleUnit: "laps", minimum: { score: 10, week: 10 } },
  racecraft: { sampleUnit: "races", minimum: { score: 5, week: 5 } },
};

export function trait(id: DriverTraitId, current: number | null, previous: number | null = null, overrides: Partial<DriverTrait> = {}): DriverTrait {
  const unavailableReason = overrides.unavailableReason ?? (current === null ? "not-enough-evidence" : null);
  return {
    id,
    ...UNITS[id],
    current: { score: current, samples: current === null ? 0 : 20 },
    previous: { score: previous, samples: previous === null ? 0 : 20 },
    delta: current === null || previous === null ? null : current - previous,
    unavailableReason,
    samplesNeeded: unavailableReason === "not-enough-evidence" ? UNITS[id].minimum.score : null,
    topDetector: null,
    weeks: traitWeeks(current === null ? {} : { 24: current, 25: current }),
    findings: [],
    ...overrides,
  };
}

export const SIX_TRAITS = [trait("braking", 80, 84), trait("trail-braking", 75, 70), trait("throttle", 70, 70), trait("consistency", 65, 70), trait("tyre-management", 60, 70), trait("racecraft", 55, 70)];

/** The six traits with some of them replaced. */
export const withTraits = (...changed: DriverTrait[]) => SIX_TRAITS.map((item) => changed.find(({ id }) => id === item.id) ?? item);

export const paceWeeks = (paces: Record<number, number> = {}): DriverProfileOverview["pace"]["weeks"] =>
  WEEK_STARTS.map((from, index) => ({ from, paceLaps: index in paces ? 10 : 0, medianPacePct: paces[index] ?? null }));

export const NO_PACE: DriverProfileOverview["pace"] = {
  current: { paceLaps: 0, medianPacePct: null, cleanRate: null },
  previous: { paceLaps: 0, medianPacePct: null, cleanRate: null },
  paceDeltaPct: null, cleanRateDelta: null, paceDirection: "unavailable", weeks: paceWeeks(),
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

export const cornerStatus = (overrides: Partial<DriverCornerBuildStatus> = {}): DriverCornerBuildStatus => ({
  state: "idle", eligibleSessions: 12, builtSessions: 12, run: { done: 0, total: 0, failed: 0 }, ...overrides,
});

export function driverTurn(overrides: Partial<DriverTurn> = {}): DriverTurn {
  return {
    carId: "7", carName: "Example car", trackId: "3", trackName: "Example track", cornerIndex: 3, cornerLabel: "T4", passes: 18, sessions: 4,
    timeSpreadS: { current: 0.41, previous: 0.52 },
    minSpeedMps: { current: 20, previous: 19 },
    minSpeedSpreadMps: { current: 2, previous: 3 },
    brakeReleaseSpreadM: { current: 11.5, previous: null },
    throttlePickupSpreadM: { current: 16.2, previous: 14 },
    minSpeedTrendMpsPer30d: 0.3,
    ...overrides,
  };
}

export function cornerAnalysis(turns: DriverTurn[] = [driverTurn()], overrides: Partial<DriverCornerAnalysis> = {}): DriverCornerAnalysis {
  return {
    version: 1,
    gameId: "f1-2025",
    windows: driverOverview().windows,
    coverage: { eligibleLaps: 42, measuredLaps: 40 },
    summary: {
      turnsMeasured: turns.length,
      timeSpreadS: { current: 0.14, previous: 0.19 },
      throttleRampS: { current: 0.62, previous: 0.55 },
      steeringSpreadPerS: { current: 0.08, previous: null },
    },
    turns,
    ...overrides,
  };
}
