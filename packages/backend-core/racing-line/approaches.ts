import {
  DEFAULT_STRAIGHT_PENALTY,
  type LineCosts,
  type MinCurvatureOptions,
  type StraightPenalty,
  type VehicleLimits,
} from "@raceiq/shared/racing/tracks/racing-line";

export interface RacingLineApproach {
  name: string;
  description: string;
  options: (limits: VehicleLimits) => MinCurvatureOptions;
}

export const TRIMMED_STRAIGHT_PENALTY: StraightPenalty = { ...DEFAULT_STRAIGHT_PENALTY, skipAfterExit: 75, skipBeforeEntry: 25 };
export const NO_STRAIGHT_PENALTY: StraightPenalty = { ...DEFAULT_STRAIGHT_PENALTY, weight: 0 };

const costs = (limits: VehicleLimits, extra: Omit<LineCosts, "limits">): LineCosts => ({ limits, ...extra });

const PURE_MIN_CURVATURE_APPROACH: RacingLineApproach = { name: "Pure min curvature", description: "No straight penalty, no costs", options: () => ({ straightPenalty: NO_STRAIGHT_PENALTY }) };
const TRACK_MAP_DEFAULT_APPROACH: RacingLineApproach = { name: "Track-map default", description: "Straight penalty 0.0005 on straights ≥ 250 m", options: () => ({}) };
const DEFAULT_TRIMMED_APPROACH: RacingLineApproach = { name: "Default + trims", description: "Penalty skips 75 m after exit, 25 m before entry", options: () => ({ straightPenalty: TRIMMED_STRAIGHT_PENALTY }) };
export const PERSONAL_LINE_APPROACH: RacingLineApproach = {
  name: "Exit weighting 0.5",
  description: "Trims + exit gain 0.5 (personal-line default)",
  options: (limits) => ({ straightPenalty: TRIMMED_STRAIGHT_PENALTY, costs: costs(limits, { exitGain: 0.5 }) }),
};
const BEST_SCORE_COMBO_APPROACH: RacingLineApproach = { name: "Best score combo", description: "Trims + length 0.0003 everywhere + exit gain 1", options: (limits) => ({ straightPenalty: TRIMMED_STRAIGHT_PENALTY, costs: costs(limits, { lengthWeight: 0.0003, exitGain: 1 }) }) };
const SPARE_GRIP_LENGTH_APPROACH: RacingLineApproach = { name: "Spare-grip length", description: "Trims + length 0.0001 where grip is spare + exit gain 0.25", options: (limits) => ({ straightPenalty: TRIMMED_STRAIGHT_PENALTY, costs: costs(limits, { lengthWeight: 0.0001, lengthWhereGripSpare: true, exitGain: 0.25 }) }) };
const SHORTEST_PATH_BLEND_APPROACH: RacingLineApproach = { name: "Shortest-path blend", description: "No penalty, length 0.0003 everywhere", options: (limits) => ({ straightPenalty: NO_STRAIGHT_PENALTY, costs: costs(limits, { lengthWeight: 0.0003 }) }) };
const SPEED_SQUARED_APPROACH: RacingLineApproach = { name: "Speed² weighting", description: "Default penalty, bend cost × speed²", options: (limits) => ({ costs: costs(limits, { speedExponent: 2 }) }) };

export const RACING_LINE_APPROACHES: readonly RacingLineApproach[] = [
  PURE_MIN_CURVATURE_APPROACH,
  TRACK_MAP_DEFAULT_APPROACH,
  DEFAULT_TRIMMED_APPROACH,
  PERSONAL_LINE_APPROACH,
  BEST_SCORE_COMBO_APPROACH,
  SPARE_GRIP_LENGTH_APPROACH,
  SHORTEST_PATH_BLEND_APPROACH,
  SPEED_SQUARED_APPROACH,
];

export const PERSONAL_LINE_CANDIDATES: readonly RacingLineApproach[] = [
  TRACK_MAP_DEFAULT_APPROACH,
  PERSONAL_LINE_APPROACH,
  SPARE_GRIP_LENGTH_APPROACH,
];
