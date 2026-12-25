import { ChevronDown, Trash2 } from "lucide-react";
import { forwardRef, useCallback, useImperativeHandle, useState } from "react";
import { createPortal } from "react-dom";
import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { ChatPanel, LapAnalysisText } from "@raceiq/assistant-ui/ui";
import { Button } from "@raceiq/client-ui/button";
import { PanelSectionHeader } from "@raceiq/client-ui/panel-section-header";
import { useComparisonAiSettings } from "./compare-ai-hooks";
import { InputsModal } from "./compare-ai-modals";
import { InputsSection } from "./compare-ai-sections";
import { type CompareAiPanelHandle, type CompareAiPanelProps, fetchCompareChatHistory, type InputsAnalysis } from "./compare-ai-types";

export type { CompareAiPanelHandle } from "./compare-ai-types";

export const CompareAiPanel = forwardRef<CompareAiPanelHandle, CompareAiPanelProps>(function CompareAiPanel({ lapA, lapB, panelOpen = false, headerTarget, segments: trackSegments, onJumpToFrac, keyTerms = [] }, ref) {
  const { aiConfigured } = useComparisonAiSettings();
  const openSettings = uiStore.actions.openSettings;
  const [viewing, setViewing] = useState<InputsAnalysis | null>(null);
  const [chatRemountKey, setChatRemountKey] = useState(0);
  const [analysisCollapsed, setAnalysisCollapsed] = useState(false);
  const clearChat = useCallback(() => {
    authenticatedFetch(`/api/laps/${lapA.id}/compare/${lapB.id}/chat`, { method: "DELETE" })
      .catch(() => {})
      .finally(() => setChatRemountKey((k) => k + 1));
  }, [lapA.id, lapB.id]);
  useImperativeHandle(ref, () => ({ clearChat, clearAll: clearChat }), [clearChat]);
  const configureAi = useCallback(() => openSettings("ai"), [openSettings]);
  return (
    <div className="flex flex-col flex-1 min-h-0">
      {headerTarget && createPortal(
        <div className="flex items-center gap-1">
          <Button type="button" variant="plain" size="icon-xs" onClick={() => setAnalysisCollapsed((collapsed) => !collapsed)} aria-label={`${analysisCollapsed ? "Expand" : "Collapse"} ${m.label_ai_analysis()}`} aria-expanded={!analysisCollapsed} title={m.label_ai_analysis()}>
            <ChevronDown aria-hidden="true" className={analysisCollapsed ? "-rotate-90" : ""} />
          </Button>
          <Button type="button" variant="destructive-outline" size="icon-xs" onClick={clearChat} aria-label={m.compare_clear_chat()} title={m.compare_clear_chat()}>
            <Trash2 aria-hidden="true" />
          </Button>
        </div>,
        headerTarget,
      )}
      <div className="flex max-h-[50%] min-h-0 shrink-0 flex-col gap-2 overflow-y-auto bg-app-surface px-3 py-2">
        {headerTarget === undefined && <PanelSectionHeader title={m.label_ai_analysis()} collapsed={analysisCollapsed} onToggle={() => setAnalysisCollapsed((collapsed) => !collapsed)} />}
        {!analysisCollapsed && (
            <InputsSection
              lapAId={lapA.id}
              lapBId={lapB.id}
              panelOpen={panelOpen}
              aiConfigured={aiConfigured}
              configureAi={configureAi}
              onView={setViewing}
            />
        )}
      </div>
        <div className="flex-1 min-h-0 flex flex-col border-t border-app-border">
          {headerTarget === undefined && <div className="flex justify-end px-2 pt-1">
            <Button type="button" variant="destructive-outline" size="icon-xs" onClick={clearChat} aria-label={m.compare_clear_chat()} title={m.compare_clear_chat()}>
              <Trash2 aria-hidden="true" />
            </Button>
          </div>}
          <ChatPanel
            kind="compare"
            keyTerms={[...keyTerms, ...(trackSegments ?? []).map((segment) => segment.name)]}
            key={`${lapA.id}:${lapB.id}:${chatRemountKey}`}
            api={`/api/laps/${lapA.id}/compare/${lapB.id}/chat`}
            fetchHistory={(gen) => fetchCompareChatHistory(lapA.id, lapB.id, gen)}
            historyQueryKey={["compare-chat-history", lapA.id, lapB.id, chatRemountKey]}
            remountKey={`${lapA.id}:${lapB.id}:${chatRemountKey}`}
            compactThreadId={`compare-${Math.min(lapA.id, lapB.id)}-${Math.max(lapA.id, lapB.id)}`}
            components={{ Text: LapAnalysisText }}
          />
        </div>
      {viewing && <InputsModal analysis={viewing} onClose={() => setViewing(null)} trackSegments={trackSegments} onJumpToFrac={onJumpToFrac} loadedPair={{ lapAId: lapA.id, lapBId: lapB.id }} />}
    </div>
  );
});
