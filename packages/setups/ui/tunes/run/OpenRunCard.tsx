import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { m } from "@raceiq/client-platform/messages";
import { useEndExperimentRun } from "../../queries/experiments";
import { CARD, CARD_PILL, PRIMARY_PILL, QUIET } from "../../tune/browser/styles";
import { runErrorText, runProgress, runStateLabel } from "./run-text";

/** Leads back to the open test from the list of experiments. */
export function OpenRunCard({ run, onOpen }: { run: ExperimentRunView; onOpen: () => void }) {
  const end = useEndExperimentRun();
  return (
    <section aria-label={runStateLabel(run)} className={`${CARD} flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2.5 px-5.5 py-4`}>
      <div className="min-w-0 flex-1 basis-56">
        <p className={`text-app-detail font-medium ${run.state === "recording" ? "text-status-success" : "text-app-text-muted"}`}>{runStateLabel(run)}</p>
        <h2 className="text-app-heading font-medium text-app-text [overflow-wrap:anywhere]">{[run.experimentName, run.version?.label].filter(Boolean).join(" · ")}</h2>
        <p className={QUIET}>{runProgress({ ...run, version: null })}</p>
      </div>
      <button type="button" className={PRIMARY_PILL} onClick={onOpen}>{m.experiment_run_open()}</button>
      <button type="button" className={CARD_PILL} disabled={end.isPending} onClick={() => end.mutate(run.id)}>{m.experiment_run_end()}</button>
      {end.isPending && <p role="status" className={`w-full ${QUIET}`}>{m.experiment_run_wait()}</p>}
      {end.error && <p role="alert" className="w-full text-app-detail text-status-danger">{runErrorText(end.error)}</p>}
    </section>
  );
}
