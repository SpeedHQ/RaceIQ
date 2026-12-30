import type { ExperimentRunView, LapRejectReason } from "@raceiq/shared/racing/experiments/run";
import type { m } from "@raceiq/client-platform/messages";

export const ENDED_RUN_VISIBLE_MS = 30_000;
const MIN_LAPS_TO_COMPARE = 3;

export const REJECT_REASON_KEYS = {
  "track-limits": "overlays_experiment_reason_track_limits",
  "car-reset": "overlays_experiment_reason_car_reset",
  incomplete: "overlays_experiment_reason_incomplete",
  "game-invalid": "overlays_experiment_reason_game_invalid",
  "pit-lap": "overlays_experiment_reason_pit_lap",
  "session-type": "overlays_experiment_reason_session_type",
  unknown: "overlays_experiment_reason_unknown",
} as const satisfies Record<LapRejectReason, keyof typeof m>;

/** How long an AC Evo run stays on screen: forever while open, briefly once ended. */
export function experimentRunVisibleMs(run: ExperimentRunView | null | undefined, now: number): number {
  if (!run || run.gameId !== "ac-evo") return 0;
  if (run.state !== "ended") return Number.POSITIVE_INFINITY;
  return run.endedAt ? Math.max(0, Date.parse(run.endedAt) + ENDED_RUN_VISIBLE_MS - now) : 0;
}

export function experimentRunNeedsAction(run: ExperimentRunView | null): boolean {
  return run?.state === "waiting-setup" || run?.state === "paused";
}

export function experimentRunComplete(run: ExperimentRunView): boolean {
  return run.state === "recording" && run.cleanLaps >= run.targetLaps;
}

export function enoughLapsToCompare(run: ExperimentRunView): boolean {
  return run.cleanLaps >= MIN_LAPS_TO_COMPARE;
}

export const SAMPLE_EXPERIMENT_RUN: ExperimentRunView = {
  id: 0,
  revision: 0,
  experimentId: 0,
  experimentName: "296 GT3 @ Brands Hatch Indy",
  gameId: "ac-evo",
  version: { id: 0, label: "v2", kind: "setup", setupFileName: "race_v2.carsetup", bestLapSec: 46.702 },
  comparedVersion: { id: 0, label: "v1", bestLapSec: 46.812 },
  state: "recording",
  pauseReason: null,
  endReason: null,
  targetLaps: 5,
  cleanLaps: 2,
  outing: 1,
  inPits: false,
  outings: [{ number: 1, cleanLaps: 2, lapCount: 3, bestLapSec: 46.702 }],
  unassignedLapIds: [],
  lastLap: { id: 0, lapTimeSec: 46.702, counted: true, reason: null },
  changes: [],
  verdict: null,
  verdictDeltaSec: null,
  startedAt: "2026-01-01T00:00:00.000Z",
  endedAt: null,
};
