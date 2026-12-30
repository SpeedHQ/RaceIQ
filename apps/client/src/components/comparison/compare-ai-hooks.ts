import type { AnalysisStaleReason } from "@raceiq/shared/racing/laps/lap-reprocess";
import { type ReportSource, type SavedReport, useReport } from "@raceiq/assistant-ui/ui";
import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { useMemo } from "react";
import type { InputsAnalysis } from "./compare-ai-types";

interface InputsAnswer {
  analysis: string | InputsAnalysis | null;
  cached?: boolean;
  outdated?: boolean;
  staleReason?: AnalysisStaleReason;
}

function inputsReportSource(lapAId: number, lapBId: number): ReportSource<InputsAnalysis> {
  const path = `/api/laps/${lapAId}/compare/${lapBId}/inputs-analyse`;
  const saved = ({ analysis, outdated, staleReason }: InputsAnswer): SavedReport<InputsAnalysis> | null => {
    const parsed = typeof analysis === "string" ? analysis && (JSON.parse(analysis) as InputsAnalysis) : analysis;
    return parsed ? { report: parsed, outdated, staleReason } : null;
  };
  return {
    key: `${lapAId}:${lapBId}`,
    load: async () => {
      const response = await authenticatedFetch(`${path}?cacheOnly=true`, { method: "POST" });
      if (!response.ok) return null;
      const answer = (await response.json()) as InputsAnswer;
      return answer.cached ? saved(answer) : null;
    },
    status: async () => (await authenticatedFetch(`${path}/status`)).json(),
    run: async (regenerate) => {
      const response = await authenticatedFetch(`${path}${regenerate ? "?regenerate=true" : ""}`, { method: "POST" });
      if (!response.ok) {
        const { error } = (await response.json().catch(() => ({ error: m.compare_unknown_error() }))) as { error?: string };
        throw new Error(error || `HTTP ${response.status}`);
      }
      const report = saved((await response.json()) as InputsAnswer);
      if (!report) throw new Error(m.compare_analyse_inputs_failed());
      return report;
    },
    remove: async () => {
      const response = await authenticatedFetch(path, { method: "DELETE" });
      if (!response.ok) throw new Error(m.aipanel_delete_failed());
    },
  };
}

/** The AI report on the inputs of two laps, or an empty one while there is no pair. */
export function useInputsReport(lapAId: number | undefined, lapBId: number | undefined) {
  return useReport(useMemo(() => (lapAId === undefined || lapBId === undefined ? null : inputsReportSource(lapAId, lapBId)), [lapAId, lapBId]));
}
