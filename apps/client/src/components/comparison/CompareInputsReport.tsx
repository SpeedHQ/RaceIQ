import { type Report, ReportButton, useReportLaunch } from "@raceiq/assistant-ui/ui";
import { m } from "@raceiq/client-platform/messages";
import { useRef, useState } from "react";
import type { InputsAnalysis } from "./compare-ai-types";
import { InputsReport, type InputsReportProps, InputsReportRunning } from "./InputsReport";

/** The button for the AI report on both laps' inputs, then its run, then the report itself. */
export function CompareInputsReport({ report, ...segments }: { report: Report<InputsAnalysis> } & Pick<InputsReportProps, "trackSegments" | "onJumpToFrac">) {
  const { configured, launch } = useReportLaunch(report.run);
  const slot = useRef<HTMLDivElement>(null);
  const [hasRun, setHasRun] = useState(false);
  const { report: analysis, loading, deleting, outdated, error, remove } = report;

  // The pressed button goes away with its state, so focus stays on the place that shows the next one.
  const keepFocus = () => slot.current?.focus({ preventScroll: true });
  const run = (regenerate: boolean) => {
    if (configured) {
      setHasRun(true);
      keepFocus();
    }
    launch(regenerate);
  };
  const removeReport = () => {
    if (!window.confirm(m.compare_inputs_delete_confirmation())) return;
    keepFocus();
    void remove();
  };

  return (
    <div ref={slot} tabIndex={-1} className="@container/report min-w-0 outline-none">
      <div role="status">{loading && <InputsReportRunning />}</div>
      {!loading && (analysis
        ? <InputsReport {...segments} analysis={analysis} outdated={outdated} error={error} disabled={deleting} isNew={hasRun} onRegenerate={() => run(true)} onDelete={removeReport} />
        : <ReportButton report={report} configured={configured} runLabel={m.compare_laps_with_ai()} runningLabel={m.compare_inputs_comparing()} onRun={run} />)}
    </div>
  );
}
