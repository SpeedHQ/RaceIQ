import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { useAssignExperimentRunLaps, useConfirmExperimentRunSetup, useEndExperimentRun, useResumeExperimentRun } from "../../queries/experiments";

/** Everything a driver can do with an existing test. An action clears the error of the one before it. */
export function useRunControls(run: ExperimentRunView | null) {
  const confirm = useConfirmExperimentRunSetup();
  const resume = useResumeExperimentRun();
  const end = useEndExperimentRun();
  const assign = useAssignExperimentRunLaps();
  const all = [confirm, resume, end, assign];
  const act = (action: () => void) => () => {
    for (const mutation of all) mutation.reset();
    action();
  };
  const version = run?.version;
  return {
    pending: all.some((mutation) => mutation.isPending),
    error: all.find((mutation) => mutation.error)?.error ?? null,
    confirm: act(() => { if (run && version) confirm.mutate({ runId: run.id, versionId: version.id }); }),
    resume: act(() => { if (run) resume.mutate(run.id); }),
    end: act(() => { if (run) end.mutate(run.id); }),
    assign: act(() => { if (run && version) assign.mutate({ runId: run.id, versionId: version.id, lapIds: run.unassignedLapIds }); }),
  };
}

export type RunControls = ReturnType<typeof useRunControls>;
