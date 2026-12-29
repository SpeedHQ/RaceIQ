import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import type { UIMessage } from "ai";
import { type ComponentProps, type Ref, useImperativeHandle, useState } from "react";
import { ChatPanel } from "../ai-chat/ChatPanel";
import { LapAnalysisText } from "../ai-chat/LapAnalysisText";

async function fetchLapChatHistory(lapId: number, gen?: number): Promise<UIMessage[]> {
  const url = gen === undefined ? `/api/laps/${lapId}/chat` : `/api/laps/${lapId}/chat?gen=${gen}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chat history failed (${res.status})`);
  const data = (await res.json()) as { messages?: UIMessage[] };
  return (data.messages ?? []).filter((m) => m.role === "user" || m.role === "assistant");
}

export interface AiPanelHandle {
  clearChat: () => void;
  /** Also drops the saved lap report. */
  clearAll: () => void;
}

const LAP_CHAT_COMPONENTS = { Text: LapAnalysisText };

/** The chat about one lap. */
export function AiPanel({ ref, lapId, carName, trackName, segments, ...page }: {
  ref?: Ref<AiPanelHandle>;
  lapId: number;
  carName: string;
  trackName: string;
  segments?: { name: string }[] | null;
} & Pick<ComponentProps<typeof ChatPanel>, "closed" | "headerActions" | "onChanged">) {
  const [clearCount, setClearCount] = useState(0);
  useImperativeHandle(ref, () => {
    const clear = (query: string) => {
      authenticatedFetch(`/api/laps/${lapId}/chat${query}`, { method: "DELETE" })
        .catch(() => {})
        .finally(() => setClearCount((count) => count + 1));
    };
    return { clearChat: () => clear("?keepAnalysis=true"), clearAll: () => clear("") };
  }, [lapId]);

  return (
    <ChatPanel
      {...page}
      kind="lap"
      keyTerms={[trackName, carName, ...(segments ?? []).map(({ name }) => name)].filter(Boolean)}
      key={`${lapId}:${clearCount}`}
      api={`/api/laps/${lapId}/chat`}
      clearChatApi={`/api/laps/${lapId}/chat?keepAnalysis=true`}
      fetchHistory={(gen) => fetchLapChatHistory(lapId, gen)}
      historyQueryKey={["lap-chat-history", lapId, clearCount]}
      remountKey={`${lapId}:${clearCount}`}
      compactThreadId={`lap-${lapId}`}
      components={LAP_CHAT_COMPONENTS}
    />
  );
}
