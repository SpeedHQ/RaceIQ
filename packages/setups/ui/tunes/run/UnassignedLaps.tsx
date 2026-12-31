import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { m } from "@raceiq/client-platform/messages";
import { CARD_PILL } from "../../tune/browser/styles";
import type { RunControls } from "./useRunControls";

/** Laps driven before the test had a setup. They can join a version once there is one. */
export function UnassignedLaps({ run, controls }: { run: ExperimentRunView; controls: RunControls }) {
  const count = run.unassignedLapIds.length;
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className="text-app-detail text-status-warning">{m.experiment_run_unassigned({ count })}</p>
      {run.version && (run.state === "recording" || run.state === "ended") && (
        <button type="button" className={CARD_PILL} disabled={controls.pending} onClick={controls.assign}>{m.experiment_run_add_laps({ count, version: run.version.label })}</button>
      )}
    </div>
  );
}
