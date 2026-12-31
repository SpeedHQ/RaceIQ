import type { UIMessage } from "ai";
import type { ComponentProps } from "react";
import { ChatPanel } from "../ai-chat/ChatPanel";
import { LapAnalysisText } from "../ai-chat/LapAnalysisText";

async function fetchLapChatHistory(lapId: number, gen?: number): Promise<UIMessage[]> {
  const url = gen === undefined ? `/api/laps/${lapId}/chat` : `/api/laps/${lapId}/chat?gen=${gen}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Chat history failed (${res.status})`);
  const data = (await res.json()) as { messages?: UIMessage[] };
  return (data.messages ?? []).filter((m) => m.role === "user" || m.role === "assistant");
}

const LAP_CHAT_COMPONENTS = { Text: LapAnalysisText };

/** The chat about one lap. */
export function AiPanel({ lapId, carName, trackName, segments, ...page }: {
  lapId: number;
  carName: string;
  trackName: string;
  segments?: { name: string }[] | null;
} & Pick<ComponentProps<typeof ChatPanel>, "closed" | "headerActions" | "onChanged">) {
  return (
    <ChatPanel
      {...page}
      kind="lap"
      keyTerms={[trackName, carName, ...(segments ?? []).map(({ name }) => name)].filter(Boolean)}
      key={lapId}
      api={`/api/laps/${lapId}/chat`}
      fetchHistory={(gen) => fetchLapChatHistory(lapId, gen)}
      historyQueryKey={["lap-chat-history", lapId]}
      remountKey={`${lapId}`}
      compactThreadId={`lap-${lapId}`}
      components={LAP_CHAT_COMPONENTS}
    />
  );
}
