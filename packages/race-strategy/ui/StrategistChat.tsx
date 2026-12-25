import { useMemo, type ComponentType, type PropsWithChildren, type ReactNode } from "react";
import type { ToolCallMessagePartProps } from "@assistant-ui/react";
import { ChatPanel } from "@raceiq/assistant-ui/ui";
import type { RaceStrategyToolCall } from "../contracts";
import { fetchStrategistHistory } from "./rpc";

interface StrategistChatProps {
  /** Saved plans chat on their id; unsaved plans on a client draft id. */
  planId?: string;
  draftId: string;
  /** Track and car names for speech recognition. */
  keyTerms?: string[];
  /** Read at send time so each turn carries the current unsaved draft. */
  body: () => Record<string, unknown>;
  ToolCall: ComponentType<RaceStrategyToolCall>;
  emptyState?: ReactNode;
  className?: string;
}

export function StrategistChat({ planId, draftId, body, ToolCall, emptyState, className, keyTerms }: StrategistChatProps) {
  const api = planId ? `/api/race-plans/${encodeURIComponent(planId)}/chat` : `/api/race-plans/drafts/${draftId}/chat`;
  const threadKey = planId ?? draftId;
  const components = useMemo(() => ({
    ToolFallback: ({ toolName, toolCallId, args, result, status }: ToolCallMessagePartProps) =>
      <ToolCall toolName={toolName} toolCallId={toolCallId} args={args} result={result} status={status} />,
    // Strategist edits apply when their card mounts, so tool calls must not hide in a collapsed group.
    ToolGroup: ({ children }: PropsWithChildren) => <>{children}</>,
  }), [ToolCall]);
  return (
    <ChatPanel
      kind="race-plan"
      api={api}
      clearChatApi={api}
      fetchHistory={() => fetchStrategistHistory(planId, draftId)}
      historyQueryKey={["race-strategist-chat", threadKey]}
      remountKey={threadKey}
      extraBody={body}
      keyTerms={keyTerms}
      components={components}
      emptyState={emptyState}
      className={className}
    />
  );
}
