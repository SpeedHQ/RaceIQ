import type { RefObject } from "react";
import { createPortal } from "react-dom";
import { AiPanel, type AiPanelHandle } from "@raceiq/assistant-ui/ui";
import { AiPanelMenu } from "./AiPanelMenu";

interface AnalyseAiSidebarProps {
  lapId: number;
  headerTarget: HTMLDivElement | null;
  carName: string;
  trackName: string;
  segments: { name: string }[] | null;
  aiPanelRef: RefObject<AiPanelHandle | null>;
  onClearReport: () => void;
  /** Runs when the saved report is gone together with the chat. */
  onReportCleared: () => void;
}

export function AnalyseAiSidebar({ lapId, headerTarget, carName, trackName, segments, aiPanelRef, onClearReport, onReportCleared }: AnalyseAiSidebarProps) {
  return (
    <div className="flex h-full min-h-0 w-full flex-1 flex-col overflow-hidden bg-app-bg px-2 pb-2">
      {headerTarget && createPortal(
        <AiPanelMenu
          onClearChat={() => aiPanelRef.current?.clearChat()}
          onClearAnalysis={onClearReport}
          onClearAll={() => {
            aiPanelRef.current?.clearAll();
            onReportCleared();
          }}
        />,
        headerTarget,
      )}
      <AiPanel ref={aiPanelRef} lapId={lapId} carName={carName} trackName={trackName} segments={segments} />
    </div>
  );
}
