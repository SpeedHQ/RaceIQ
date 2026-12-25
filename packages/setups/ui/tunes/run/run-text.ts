import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import type { SetupsMessages } from "../../../contracts";

export function isRunComplete(run: ExperimentRunView): boolean {
  return run.state === "ended" || (run.state === "recording" && run.version != null && run.cleanLaps >= run.targetLaps);
}

export function runStateLabel(m: SetupsMessages, run: ExperimentRunView): string {
  if (run.state === "ended") return run.cleanLaps >= run.targetLaps ? m.experiment_run_complete() : m.experiment_run_ended();
  if (isRunComplete(run)) return m.experiment_run_complete();
  if (run.state === "paused") return m.experiment_run_paused();
  return run.state === "waiting-setup" ? m.experiment_run_waiting() : m.experiment_run_recording();
}

export function runProgress(m: SetupsMessages, run: ExperimentRunView): string {
  const inputs = { done: run.cleanLaps, target: run.targetLaps };
  return run.version ? m.experiment_run_version_progress({ ...inputs, version: run.version.label }) : m.experiment_run_progress(inputs);
}

export function lastLapText(m: SetupsMessages, lap: NonNullable<ExperimentRunView["lastLap"]>, time: string): string {
  if (lap.counted) return m.experiment_run_lap_counted({ time });
  const reasons = {
    "track-limits": m.experiment_run_reason_track_limits,
    "car-reset": m.experiment_run_reason_car_reset,
    incomplete: m.experiment_run_reason_incomplete,
    "game-invalid": m.experiment_run_reason_game_invalid,
    "pit-lap": m.experiment_run_reason_pit_lap,
    "session-type": m.experiment_run_reason_session_type,
  };
  return lap.reason && lap.reason !== "unknown" ? m.experiment_run_lap_rejected({ time, reason: reasons[lap.reason]() }) : m.experiment_run_lap_no_reason();
}

export function verdictText(m: SetupsMessages, run: ExperimentRunView): string {
  const version = run.version?.label;
  const compared = run.comparedVersion?.label;
  if (version && compared) {
    if (run.cleanLaps < 3 || run.verdict === "not-enough-data") return m.experiment_run_not_enough();
    if (run.verdict === "faster") return m.experiment_run_faster({ version, compared });
    if (run.verdict === "slower") return m.experiment_run_slower({ version, compared });
    if (run.verdict === "no-difference") return m.experiment_run_no_difference({ version, compared });
  }
  return m.experiment_run_laps_recorded({ count: run.cleanLaps });
}

export function runErrorText(m: SetupsMessages, error: Error): string {
  switch ((error as Error & { code?: string }).code) {
    case "session-type-unknown":
      return m.experiment_run_session_question();
    case "car-required":
      return m.experiment_run_car_required();
    case "layout-required":
      return m.experiment_run_layout_required();
    case "identity-mismatch":
      return m.experiment_run_identity_mismatch();
    case "version-changed":
      return m.experiment_run_version_changed();
    case "run-ended":
      return m.experiment_run_already_ended();
    case "lap-not-unassigned":
      return m.experiment_run_laps_taken();
    default:
      return m.experiment_run_action_error();
  }
}
