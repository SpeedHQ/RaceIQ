import { ChatPanel, LapAnalysisText } from "@raceiq/assistant-ui/ui";
import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { Button } from "@raceiq/client-ui/button";
import { Trash2 } from "lucide-react";
import { type ComponentProps, useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { type CompareAiPanelProps, fetchCompareChatHistory } from "./compare-ai-types";

const COMPARE_CHAT_COMPONENTS = { Text: LapAnalysisText };

/** The chat about two laps. */
export function CompareAiPanel({ lapA, lapB, headerTarget, segments = [], keyTerms = [], ...page }: CompareAiPanelProps & Pick<ComponentProps<typeof ChatPanel>, "closed" | "headerActions" | "onChanged">) {
  const [clearCount, setClearCount] = useState(0);
  const clearChat = useCallback(() => {
    authenticatedFetch(`/api/laps/${lapA.id}/compare/${lapB.id}/chat`, { method: "DELETE" })
      .catch(() => {})
      .finally(() => setClearCount((count) => count + 1));
  }, [lapA.id, lapB.id]);
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      {headerTarget && createPortal(
        <Button variant="destructive-outline" size="icon-xs" onClick={clearChat} aria-label={m.compare_clear_chat()} title={m.compare_clear_chat()}>
          <Trash2 aria-hidden="true" />
        </Button>,
        headerTarget,
      )}
      <ChatPanel
        {...page}
        kind="compare"
        keyTerms={[...keyTerms, ...segments.map((segment) => segment.name)]}
        key={`${lapA.id}:${lapB.id}:${clearCount}`}
        api={`/api/laps/${lapA.id}/compare/${lapB.id}/chat`}
        fetchHistory={(gen) => fetchCompareChatHistory(lapA.id, lapB.id, gen)}
        historyQueryKey={["compare-chat-history", lapA.id, lapB.id, clearCount]}
        remountKey={`${lapA.id}:${lapB.id}:${clearCount}`}
        compactThreadId={`compare-${Math.min(lapA.id, lapB.id)}-${Math.max(lapA.id, lapB.id)}`}
        components={COMPARE_CHAT_COMPONENTS}
      />
    </div>
  );
}
