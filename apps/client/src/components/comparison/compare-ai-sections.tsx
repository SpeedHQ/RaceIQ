import { AnalysisResultCard, AnalysisSummaryRow, OutdatedReportNotice } from "@raceiq/assistant-ui/ui";
import { m } from "@raceiq/client-platform/messages";
import { useAiRunAction, useInputsAnalysis } from "./compare-ai-hooks";
import type { InputsAnalysis } from "./compare-ai-types";

export function InputsSection({
  lapAId,
  lapBId,
  panelOpen,
  aiConfigured,
  configureAi,
  onView,
}: {
  lapAId: number;
  lapBId: number;
  panelOpen: boolean;
  aiConfigured: boolean;
  configureAi: () => void;
  onView: (analysis: InputsAnalysis) => void;
}) {
  const { analysis, outdated, loading, error, deleting, run, remove } = useInputsAnalysis(lapAId, lapBId, panelOpen);
  const runAi = useAiRunAction(aiConfigured, run, configureAi);

  return (
    <AnalysisResultCard
      title={m.compare_inputs_comparison_ab()}
      dotClass="bg-gradient-to-r from-comparison-lap-a to-comparison-lap-b"
      hasResult={!!analysis}
      loading={loading}
      error={error}
      runLabel={m.compare_inputs_compare_button()}
      loadingLabel={m.compare_inputs_comparing()}
      retryLabel={m.compare_retry()}
      onRun={() => runAi(false)}
      onRetry={() => runAi(false)}
      onRegenerate={() => runAi(true)}
      onDelete={() => void remove()}
      deleteLabel="Delete inputs comparison"
      actionsDisabled={loading || deleting}
    >
      {analysis && outdated && <OutdatedReportNotice reason={outdated.reason} onRegenerate={() => runAi(true)} disabled={loading || deleting} className="mb-1.5" />}
      {analysis && (
        <AnalysisSummaryRow title={m.compare_inputs_analysed()} detail={`${analysis.segments?.length ?? 0} segments · ${analysis.coaching?.length ?? 0} tips`} onView={() => onView(analysis)} />
      )}
    </AnalysisResultCard>
  );
}
