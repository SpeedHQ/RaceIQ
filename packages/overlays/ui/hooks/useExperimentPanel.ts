import { useEffect, useState } from "react";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { experimentRunVisibleMs } from "../lib/experiment-run";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { useConfirmExperimentRunSetup, useEndExperimentRun, useExperimentRun, useResumeExperimentRun } from "@raceiq/setups/queries/experiments";

/** The AC Evo run to show: the open one, or one that ended moments ago. */
export function useVisibleExperimentRun(): ExperimentRunView | null {
  const run = useExperimentRun().data ?? null;
  const [, expire] = useState(0);
  const remaining = experimentRunVisibleMs(run, Date.now());
  useEffect(() => {
    const ms = experimentRunVisibleMs(run, Date.now());
    if (ms <= 0 || ms === Number.POSITIVE_INFINITY) return;
    const timer = window.setTimeout(() => expire((count) => count + 1), ms);
    return () => window.clearTimeout(timer);
  }, [run]);
  return remaining > 0 ? run : null;
}

function failureText(error: Error & { code?: string }): string {
  if (error.code === "version-changed") return m.overlays_experiment_error_version_changed();
  if (error.code === "run-ended") return m.overlays_experiment_error_run_ended();
  if (error.code === "identity-mismatch") return m.overlays_experiment_error_identity();
  return m.overlays_experiment_error_generic();
}

export function useExperimentActions(run: ExperimentRunView) {
  const connected = useTelemetryStore((state) => state.connected);
  const confirm = useConfirmExperimentRunSetup();
  const resume = useResumeExperimentRun();
  const end = useEndExperimentRun();
  const [endingRunId, setEndingRunId] = useState<number | null>(null);
  const error = confirm.error ?? resume.error ?? end.error;

  function reset() {
    confirm.reset();
    resume.reset();
    end.reset();
  }
  useEffect(reset, [run.id, run.revision]);

  return {
    pending: confirm.isPending || resume.isPending || end.isPending,
    failure: !connected ? m.overlays_experiment_error_disconnected() : error ? failureText(error) : null,
    confirmingEnd: endingRunId === run.id && run.state !== "ended",
    confirmSetup: () => {
      if (!run.version) return;
      reset();
      confirm.mutate({ runId: run.id, versionId: run.version.id });
    },
    resume: () => {
      reset();
      resume.mutate(run.id);
    },
    askEnd: () => {
      reset();
      setEndingRunId(run.id);
    },
    keepGoing: () => setEndingRunId(null),
    end: () => {
      reset();
      end.mutate(run.id);
    },
  };
}
