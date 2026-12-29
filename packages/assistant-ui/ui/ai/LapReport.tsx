import { m } from "@raceiq/client-platform/messages";
import { resolveCssColor } from "@raceiq/scene-3d/rendering/css-values";
import { toPng } from "html-to-image";
import { useCallback, useRef, useState } from "react";
import { AnalysisDisplay } from "./analysis-display";
import { SetupList } from "./analysis-primitives";
import { AnalysisModalShell } from "./analysis-summary";
import type { Segment } from "./analysis-types";
import { OutdatedReportNotice } from "./outdated-report-notice";
import { ReportButton } from "./ReportButton";
import type { LapReportData } from "./useLapReport";
import { type Report, useReportLaunch } from "./useReport";

interface LapReportProps {
  report: Report<LapReportData>;
  lapId: number;
  carName: string;
  trackName: string;
  segments: Segment[] | null;
  onJumpToFrac: (frac: number) => void;
}

/** The button for one lap's AI report, and the report it opens. */
export function LapReport({ report, lapId, carName, trackName, segments, onJumpToFrac }: LapReportProps) {
  const { configured, launch } = useReportLaunch(report.run);
  const [openLapId, setOpenLapId] = useState<number | null>(null);
  return <>
    <ReportButton
      report={report}
      configured={configured}
      runLabel={m.aipanel_analyse_lap()}
      runningLabel={m.aipanel_generating_analysis()}
      finished={{ openLabel: m.ai_chat_lap_analysis(), deleteLabel: m.aipanel_delete_analysis(), deleteConfirmation: m.aipanel_delete_confirmation(), onOpen: () => setOpenLapId(lapId) }}
      onRun={launch}
    />
    {report.report && openLapId === lapId && (
      <LapReportDialog report={report} data={report.report} lapId={lapId} carName={carName} trackName={trackName} segments={segments} onJumpToFrac={onJumpToFrac}
        onRegenerate={() => launch(true)} onClose={() => setOpenLapId(null)} />
    )}
  </>;
}

function LapReportDialog({ report, data: { analysis, usage, corners, hasTune }, lapId, carName, trackName, segments, onJumpToFrac, onRegenerate, onClose }: LapReportProps & {
  data: LapReportData;
  onRegenerate: () => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState("analysis");
  const content = useRef<HTMLDivElement>(null);
  const { outdated, remove } = report;
  const busy = report.loading || report.deleting;

  const exportImage = useCallback(async () => {
    const element = content.current;
    if (!element) return;
    const { maxHeight, overflow } = element.style;
    element.style.maxHeight = "none";
    element.style.overflow = "visible";
    try {
      const link = document.createElement("a");
      link.href = await toPng(element, { backgroundColor: resolveCssColor("var(--app-bg)"), pixelRatio: 2 });
      link.download = `ai-analysis-${carName}-${trackName}.png`.replace(/\s+/g, "-");
      link.click();
    } catch (error) {
      console.error("[AI] Image export failed:", error);
    } finally {
      element.style.maxHeight = maxHeight;
      element.style.overflow = overflow;
    }
  }, [carName, trackName]);

  return (
    <AnalysisModalShell
      subtitle={[carName, trackName].filter(Boolean).join(" · ") || undefined}
      onClose={onClose}
      tabs={[
        { key: "analysis", label: m.label_ai_analysis() },
        ...(analysis.setup?.length ? [{ key: "setup", label: m.aidisplay_setup(), badge: analysis.setup.length, flag: hasTune ? undefined : m.aidisplay_best_guess() }] : []),
      ]}
      activeTab={tab}
      onTabChange={setTab}
    >
      {tab === "setup" ? (
        <SetupList setup={analysis.setup ?? []} hasTune={hasTune} lookupSegs={corners.length ? corners : segments} onJumpToFrac={onJumpToFrac} />
      ) : (
        <>
          {outdated && <OutdatedReportNotice reason={outdated.reason} onRegenerate={onRegenerate} disabled={busy} className="mb-3" />}
          <AnalysisDisplay
            analysis={analysis}
            cornerFracs={corners}
            segments={segments}
            usage={usage}
            loading={busy}
            containerRef={content}
            onJumpToFrac={onJumpToFrac}
            onExport={() => void exportImage()}
            onRegenerate={onRegenerate}
            onClear={() => {
              if (busy || !window.confirm(m.aipanel_delete_confirmation())) return;
              onClose();
              void remove();
            }}
            lapId={lapId}
          />
        </>
      )}
    </AnalysisModalShell>
  );
}
