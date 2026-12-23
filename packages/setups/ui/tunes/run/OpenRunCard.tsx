import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { useSetupsHost } from "../../host";
import { runErrorText, runProgress, runStateLabel } from "./run-text";

export function OpenRunCard({ run, onOpen }: { run: ExperimentRunView; onOpen: () => void }) {
  const { Badge, Button, m, useEndExperimentRun } = useSetupsHost();
  const end = useEndExperimentRun();
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-status-success/40 bg-status-success/10 p-3">
      <Badge variant={run.state === "recording" ? "success" : "neutral"}>{runStateLabel(m, run)}</Badge>
      <div className="min-w-0 flex-1">
        <h2 className="break-words text-sm font-semibold text-app-text">{[run.experimentName, run.version?.label].filter(Boolean).join(" · ")}</h2>
        <p className="text-app-compact text-app-text-dim">{runProgress(m, { ...run, version: null })}</p>
      </div>
      <Button variant="app-outline" size="app-sm" onClick={onOpen}>
        {m.experiment_run_open()}
      </Button>
      <Button variant="app-outline" size="app-sm" disabled={end.isPending} onClick={() => end.mutate(run.id)}>
        {m.experiment_run_end()}
      </Button>
      {end.isPending && <p className="w-full text-app-compact text-app-text-muted">{m.experiment_run_wait()}</p>}
      {end.error && (
        <p role="alert" className="w-full text-app-compact text-status-danger">
          {runErrorText(m, end.error)}
        </p>
      )}
    </div>
  );
}
