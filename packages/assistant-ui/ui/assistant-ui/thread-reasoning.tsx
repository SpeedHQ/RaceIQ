"use client";

import { useAuiState } from "@assistant-ui/react";
import type { FC, PropsWithChildren } from "react";
import { ReasoningContent, ReasoningRoot, ReasoningText, ReasoningTrigger } from "./reasoning";
import type { ThreadGroupPart } from "./thread-context";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";



function reasoningDurationMs(custom: Record<string, unknown>): number | undefined {
  const ms = (custom.reasoning as { durationMs?: number } | undefined)?.durationMs;
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

export const ReasoningTimeLabel: FC = () => {
  const ms = useAuiState((s) => {
    if (s.message.parts.some((part) => part.type === "reasoning" && part.text.trim())) return undefined;
    return reasoningDurationMs(s.message.metadata.custom);
  });
  if (ms === undefined) return null;
  const duration = new Intl.NumberFormat(getLocale(), {
    style: "unit", unit: ms < 1000 ? "millisecond" : "second", maximumFractionDigits: 1,
  }).format(ms < 1000 ? ms : ms / 1000);
  return <p className="text-muted-foreground py-1.5 text-app-label tabular-nums">{m.ai_chat_thought_for({ duration })}</p>;
};

function useReasoningDurationSec(): number | undefined {
  return useAuiState((s) => {
    const ms = reasoningDurationMs(s.message.metadata.custom);
    return ms === undefined ? undefined : Math.max(1, Math.round(ms / 1000));
  });
}

export const ReasoningGroupFallback: FC<PropsWithChildren<{ group: ThreadGroupPart }>> = ({ group, children }) => {
  const startIndex = group.indices[0] ?? 0;
  const endIndex = group.indices[group.indices.length - 1] ?? -1;
  const isReasoningStreaming = useAuiState((s) => {
    if (s.message.status?.type !== "running") return false;
    const lastIndex = s.message.parts.length - 1;
    if (lastIndex < 0) return false;
    const lastType = s.message.parts[lastIndex]?.type;
    if (lastType !== "reasoning") return false;
    return lastIndex >= startIndex && lastIndex <= endIndex;
  });
  const durationSec = useReasoningDurationSec();
  return (
    <ReasoningRoot streaming={isReasoningStreaming}>
      <ReasoningTrigger active={isReasoningStreaming} duration={isReasoningStreaming ? undefined : durationSec} />
      <ReasoningContent aria-busy={isReasoningStreaming}>
        <ReasoningText>{children}</ReasoningText>
      </ReasoningContent>
    </ReasoningRoot>
  );
};

export const ReasoningPart: FC<PropsWithChildren> = ({ children }) => {
  const isReasoningStreaming = useAuiState((s) => s.message.status?.type === "running" && s.message.parts[s.message.parts.length - 1]?.type === "reasoning");
  const durationSec = useReasoningDurationSec();
  const hasText = useAuiState((s) => s.part.type === "reasoning" && Boolean(s.part.text.trim()));
  if (!isReasoningStreaming && !hasText) return null;
  return (
    <ReasoningRoot streaming={isReasoningStreaming}>
      <ReasoningTrigger active={isReasoningStreaming} duration={isReasoningStreaming ? undefined : durationSec} />
      <ReasoningContent aria-busy={isReasoningStreaming}>
        <ReasoningText>{children}</ReasoningText>
      </ReasoningContent>
    </ReasoningRoot>
  );
};
