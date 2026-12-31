import { z } from "zod";

export const RUN_MIN_CLEAN_LAPS = 3;
export const RUN_MAX_TARGET_LAPS = 20;
const SHORT_LAP_MAX_SEC = 90;
const SHORT_LAP_TARGET = 5;

const RUN_GAMES = ["ac-evo", "acc", "f1-2025"] as const;
export type RunGameId = (typeof RUN_GAMES)[number];

const RUN_STATES = ["waiting-setup", "recording", "paused", "ended"] as const;
export type RunState = (typeof RUN_STATES)[number];

export type RunPauseReason = "game-disconnected" | "restarted" | "identity-unknown";
export type RunEndReason = "driver" | "identity-changed";
export type RunVerdict = "faster" | "slower" | "no-difference" | "not-enough-data";

const LAP_REJECT_REASONS = [
  "track-limits",
  "car-reset",
  "incomplete",
  "game-invalid",
  "pit-lap",
  "session-type",
  "unknown",
] as const;
export type LapRejectReason = (typeof LAP_REJECT_REASONS)[number];

/** One trip out of the pits inside a run. */
export interface ExperimentOutingView {
  number: number;
  cleanLaps: number;
  lapCount: number;
  bestLapSec: number | null;
}

export interface ExperimentRunView {
  id: number;
  /** Increases on every change. Clients ignore a revision that is not newer for the same run. */
  revision: number;
  experimentId: number;
  experimentName: string;
  gameId: RunGameId;
  version: {
    id: number;
    label: string;
    kind: "setup" | "drill";
    setupFileName: string | null;
    bestLapSec: number | null;
  } | null;
  comparedVersion: { id: number; label: string; bestLapSec: number | null } | null;
  state: RunState;
  pauseReason: RunPauseReason | null;
  endReason: RunEndReason | null;
  targetLaps: number;
  cleanLaps: number;
  outing: number;
  /** Null when the game does not tell. */
  inPits: boolean | null;
  /** Outings with laps of `version`, ascending. */
  outings: ExperimentOutingView[];
  unassignedLapIds: number[];
  lastLap: { id: number; lapTimeSec: number; counted: boolean; reason: LapRejectReason | null } | null;
  changes: { label: string; from: string | null; to: string }[];
  verdict: RunVerdict | null;
  /** Mean of `version` minus `comparedVersion`. */
  verdictDeltaSec: number | null;
  startedAt: string;
  endedAt: string | null;
}

export const EXPERIMENT_RUN_UPDATED = "experiment-run-updated";

export type ExperimentRunErrorCode =
  | "experiment-not-found"
  | "run-not-found"
  | "run-open"
  | "run-ended"
  | "session-type-unknown"
  | "identity-mismatch"
  | "car-required"
  | "layout-required"
  | "version-changed"
  | "lap-not-unassigned";

export const StartRunSchema = z.object({
  versionId: z.number().int().positive().optional(),
  targetLaps: z.number().int().min(RUN_MIN_CLEAN_LAPS).max(RUN_MAX_TARGET_LAPS).optional(),
  allowUnknownSession: z.boolean().optional(),
});
export const ConfirmRunSetupSchema = z.object({ versionId: z.number().int().positive() });
export const AssignRunLapsSchema = z.object({
  versionId: z.number().int().positive(),
  lapIds: z.array(z.number().int().positive()).min(1),
});

export function suggestedTargetLaps(estimatedLapSec: number | null): number {
  return estimatedLapSec != null && estimatedLapSec > 0 && estimatedLapSec <= SHORT_LAP_MAX_SEC ? SHORT_LAP_TARGET : RUN_MIN_CLEAN_LAPS;
}
