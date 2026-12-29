import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import type { AnalysisStaleReason } from "@raceiq/shared/racing/laps/lap-reprocess";
import { useMemo } from "react";
import { fetchCachedLapAnalysis } from "../rpc";
import { parseLapAnalysisForDisplay, parseLapAnalysisObjectForDisplay } from "./analysis-display-data";
import type { AnalysisData, AnalysisUsage, Segment } from "./analysis-types";
import { type ChatStreamError, readChatStream } from "./chat-stream";
import { type ReportSource, type SavedReport, useReport } from "./useReport";

interface LapReportAnswer {
  analysis: string | object | null;
  cached?: boolean;
  outdated?: boolean;
  staleReason?: AnalysisStaleReason;
  usage?: AnalysisUsage;
  cornerFracs?: { label: string; startFrac: number; endFrac: number }[];
  hasTune?: boolean;
}

export interface LapReportData {
  analysis: AnalysisData;
  usage: AnalysisUsage | null;
  corners: Segment[];
  hasTune: boolean;
}

function streamErrorText(event: ChatStreamError): string {
  const parts = [event.message];
  const statusCode = typeof event.statusCode === "number" ? event.statusCode : event.upstream?.code;
  const status = event.upstream?.status;
  if (statusCode || status) parts.push(`(${statusCode ?? "error"}${status ? ` ${status}` : ""})`);
  if (event.modelId) parts.push(`[${event.modelId}]`);
  if (event.retryable) parts.push(m.aipanel_retryable());
  return parts.join(" ");
}

function lapReport({ analysis, outdated, staleReason, usage, cornerFracs = [], hasTune }: LapReportAnswer, lapId: number): SavedReport<LapReportData> | null {
  const parsed = (typeof analysis === "string" ? parseLapAnalysisForDisplay(analysis) : parseLapAnalysisObjectForDisplay(analysis) ?? analysis) as AnalysisData | null;
  if (!parsed) return null;
  return {
    outdated,
    staleReason,
    report: {
      analysis: { ...parsed, lapId: parsed.lapId ?? lapId },
      usage: usage ?? null,
      corners: cornerFracs.map(({ label, startFrac, endFrac }) => ({ type: "corner", name: label, startFrac, endFrac })),
      hasTune: hasTune === true,
    },
  };
}

/** A saved report comes back as JSON, a new one at the end of a stream that pings while the model works. */
async function runAnswer(response: Response): Promise<LapReportAnswer> {
  if (!response.headers.get("content-type")?.includes("application/x-ndjson")) return (await response.json()) as LapReportAnswer;
  let answer: LapReportAnswer | undefined;
  await readChatStream(response, (event) => {
    if (event.type === "error") throw new Error(streamErrorText(event as unknown as ChatStreamError));
    if (event.type === "result") answer = event as unknown as LapReportAnswer;
  });
  if (!answer) throw new Error(m.aipanel_stream_no_result());
  return answer;
}

function lapReportSource(lapId: number): ReportSource<LapReportData> {
  const path = `/api/laps/${lapId}/analyse`;
  return {
    key: `lap-${lapId}`,
    load: async () => {
      const response = await fetchCachedLapAnalysis(lapId);
      if (!response.ok) return null;
      const answer = (await response.json()) as LapReportAnswer;
      return answer.cached ? lapReport(answer, lapId) : null;
    },
    status: async () => (await authenticatedFetch(`${path}/status`)).json(),
    run: async (regenerate) => {
      const response = await authenticatedFetch(`${path}${regenerate ? "?regenerate=true" : ""}`, { method: "POST" });
      if (!response.ok) {
        const { error } = (await response.json().catch(() => ({ error: m.aipanel_unknown_error() }))) as { error?: string };
        throw new Error(error || `HTTP ${response.status}`);
      }
      const answer = await runAnswer(response);
      // A model that spends every step on tools ends without any text.
      if (typeof answer.analysis === "string" && !answer.analysis.trim()) throw new Error(m.aipanel_no_text_error());
      const report = lapReport(answer, lapId);
      if (!report) throw new Error(m.aipanel_fetch_failed());
      return report;
    },
    remove: async () => {
      const response = await authenticatedFetch(path, { method: "DELETE" });
      if (!response.ok) throw new Error(m.aipanel_delete_failed());
    },
  };
}

/** The AI report of one lap. */
export function useLapReport(lapId: number | null) {
  return useReport(useMemo(() => (lapId === null ? null : lapReportSource(lapId)), [lapId]));
}
