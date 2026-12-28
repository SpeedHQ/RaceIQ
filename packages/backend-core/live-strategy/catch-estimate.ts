import type { EngineerCatchEstimate, EngineerCatchState } from "@raceiq/shared/racing/live/engineer-questions";
import { sampleStandardDeviation } from "./segment-lap-history";

const CHANGES_USED = 5;
const MIN_CHANGES = 3;
const MIN_GAIN_S_PER_LAP = 0.05;
/** Gap differences are not exact in floating point: 5.1 - 5.05 is just under 0.05. */
const ROUNDING_TOLERANCE = 1e-9;

export interface CatchInput {
  /** Current gap in seconds, positive whichever car is ahead. Null when the game gives none. */
  gapS: number | null;
  /** Seconds the gap shrank over each usable lap, oldest first; negative when it grew. */
  changes: readonly number[];
  targetInPit: boolean;
  /** The target is a lap or more away. */
  lapped: boolean;
  /** Lap the player is driving now. */
  currentLap: number | null;
  totalLaps: number | null;
  /** The active plan; its `nextStopLap` is null when no stop is left. */
  plan: { nextStopLap: number | null } | null;
}

const isBelow = (value: number, limit: number): boolean => value < limit - ROUNDING_TOLERANCE;

function withoutLaps(state: EngineerCatchState, gainSPerLap: number | null): EngineerCatchEstimate {
  return { state, gainSPerLap, laps: null, atLap: null, beforeFinish: null, stopDueFirst: null };
}

/** Laps until one car reaches the other, as defined under "Laps to catch" in the race engineer questions contract. */
export function estimateCatch(input: CatchInput): EngineerCatchEstimate {
  if (input.targetInPit) return withoutLaps("in-pit", null);
  if (input.lapped) return withoutLaps("lapped", null);
  const used = input.changes.slice(-CHANGES_USED);
  if (input.gapS === null || used.length < MIN_CHANGES) return withoutLaps("too-early", null);

  const gain = used.reduce((sum, change) => sum + change, 0) / used.length;
  const uncertainty = sampleStandardDeviation(used) / Math.sqrt(used.length);
  if (isBelow(Math.abs(gain), MIN_GAIN_S_PER_LAP) || isBelow(Math.abs(gain), uncertainty)) return withoutLaps("too-close-to-call", gain);
  if (gain < 0) return withoutLaps("not-closing", gain);

  const laps = Math.ceil(input.gapS / gain - ROUNDING_TOLERANCE);
  const atLap = input.currentLap === null ? null : input.currentLap + laps;
  const nextStopLap = input.plan?.nextStopLap ?? null;
  return {
    state: "estimate",
    gainSPerLap: gain,
    laps,
    atLap,
    beforeFinish: atLap === null || input.totalLaps === null ? null : atLap <= input.totalLaps,
    stopDueFirst: atLap === null || input.plan === null ? null : nextStopLap !== null && nextStopLap <= atLap,
  };
}
