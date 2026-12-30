import { resolveChatVisionCapability } from "@raceiq/shared/integrations/ai/chat-vision";
import { createResumableSessionStorage } from "@assistant-ui/react-ai-sdk";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { useState } from "react";
import type { ThreadProps } from "../assistant-ui/thread";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { isAiChatConfigured } from "@raceiq/client-platform/settings/is-ai-configured";
import { Link } from "@tanstack/react-router";
import { deleteLapChatMessage } from "../rpc";

import { ChatCard } from "./chat-card";
import { type ChatGeneration, fetchChatGenerations, fetchChatRunStatus } from "./chat-history";
import { ChatPanelThread, type ComposerText } from "./chat-runtime";
import { resolvedResumableThreadId } from "./resumable-chat";
import { ChatModelSwitcher } from "./ChatModelSwitcher";


interface ChatPanelProps {
  /** Replaces the message box. The conversation can then be read without an AI provider, and nothing can be sent. */
  closed?: React.ReactNode;
  /** Extra buttons after the chat's own menu. */
  headerActions?: React.ReactNode;
  /** Called when a message was accepted, an answer ended or the chat was cleared. */
  onChanged?: () => void;
  /** Called after each message to an experiment: whether the server refused it because the version is no longer current. */
  onHeadChecked?: (stale: boolean) => void;
  kind: ThreadProps["kind"];
  api: string;
  clearChatApi?: string;
  fetchHistory: (gen?: number) => Promise<UIMessage[]>;
  historyQueryKey: unknown[];
  remountKey?: string;
  onFinish?: () => void;
  onRunningChange?: (running: boolean) => void;
  components?: ThreadProps["components"];
  inputDisabled?: boolean;
  emptyState?: React.ReactNode;
  className?: string;
  /** A function is read at send time, for bodies that track live editor state. */
  extraBody?: Record<string, unknown> | (() => Record<string, unknown>);
  compactThreadId?: string;
  /** Track, corner and car names that speech recognition should favour. */
  keyTerms?: string[];
  /** Filled into the message box for the user to send. */
  composerText?: ComposerText | null;
  /** Called once the text is in the box, so the owner can drop it before the chat remounts. */
  onComposerTextUsed?: () => void;
}

export function ChatPanel({ kind, api, clearChatApi, fetchHistory, historyQueryKey, remountKey, onFinish, onRunningChange, components, emptyState, className, extraBody, compactThreadId, inputDisabled, keyTerms, composerText, onComposerTextUsed, closed, headerActions, onChanged, onHeadChecked }: ChatPanelProps) {
  const { displaySettings } = useSettings();
  const aiConfigured = isAiChatConfigured(displaySettings);
  const visionCapability = resolveChatVisionCapability(displaySettings.chatProvider, displaySettings.chatModel);
  const queryClient = useQueryClient();
  const [clearVersion, setClearVersion] = useState(0);
  const [regenerateVersion, setRegenerateVersion] = useState(0);
  const [regenerateMessageId, setRegenerateMessageId] = useState<string>();
  const clearChat = async () => {
    try {
      const response = await authenticatedFetch(clearChatApi ?? api, { method: "DELETE" });
      if (!response.ok) throw new Error(m.ai_chat_regenerate_failed());
      await queryClient.invalidateQueries({ queryKey: historyQueryKey });
      onChanged?.();
    } finally {
      setClearVersion((version) => version + 1);
    }
  };

  const removeFailedTurn = async (messageId: string) => {
    const match = /^\/api\/laps\/([^/?]+)\/chat(?:\?.*)?$/.exec(api);
    if (!match) throw new Error(m.ai_chat_remove_failed_turn_error());
    const response = await deleteLapChatMessage(decodeURIComponent(match[1]), messageId);
    if (!response.ok) throw new Error(m.ai_chat_remove_failed_turn_error());
    await queryClient.invalidateQueries({ queryKey: historyQueryKey });
  };

  const { data: gensData } = useQuery({
    queryKey: ["chat-generations", compactThreadId],
    queryFn: () => fetchChatGenerations(compactThreadId!),
    enabled: !!compactThreadId,
    staleTime: 5_000,
  });
  const generations: ChatGeneration[] = gensData?.generations ?? (compactThreadId ? [{ threadId: compactThreadId, generation: 1, active: true }] : []);
  const activeGen = generations.length ? generations[generations.length - 1].generation : 1;
  const activeThreadId = gensData?.activeThreadId ?? compactThreadId;
  const [viewingGen, setViewingGen] = useState<number | null>(null);
  const effectiveGen = viewingGen ?? activeGen;
  const readOnly = !!compactThreadId && effectiveGen !== activeGen;
  const fullHistoryQueryKey = [...historyQueryKey, effectiveGen];
  const {
    data: history,
    isSuccess,
    isError,
    error: historyError,
  } = useQuery({
    queryKey: fullHistoryQueryKey,
    queryFn: () => fetchHistory(effectiveGen > 1 ? effectiveGen : undefined),
  });
  const { data: runStatus, isFetched: runStatusFetched } = useQuery({
    queryKey: ["chat-run-status", activeThreadId],
    queryFn: () => fetchChatRunStatus(activeThreadId!),
    enabled: !!activeThreadId,
    staleTime: 0,
    gcTime: 0,
  });
  const resumableThreadId = resolvedResumableThreadId(activeThreadId, runStatus, runStatusFetched);
  if (resumableThreadId && runStatus?.runId) {
    createResumableSessionStorage({ key: `chat-resume-${resumableThreadId}` }).setStreamId(runStatus.runId);
  }

  const regenerateChat = async (messageId: string, prompt: string) => {
    if (!activeThreadId || !prompt || !window.confirm(m.ai_chat_regenerate_confirmation())) return;
    try {
      const res = await authenticatedFetch(`/api/chats/${encodeURIComponent(activeThreadId)}/regenerate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId }),
      });
      const data = (await res.json().catch(() => null)) as { messageId?: string; error?: string } | null;
      if (!res.ok) throw new Error(data?.error ?? m.ai_chat_regenerate_failed());
      await queryClient.invalidateQueries({ queryKey: historyQueryKey });
      setRegenerateMessageId(data?.messageId ?? messageId);
      setRegenerateVersion((version) => version + 1);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : m.ai_chat_regenerate_failed());
    }
  };

  if (!aiConfigured && closed === undefined) {
    return (
      <ChatCard className={className}>
        {emptyState ?? (
          <>
            <p>{m.ai_chat_add_provider_key()}</p>
            <Link to="/settings/$section" params={{ section: "ai" }} className="inline-flex h-10 items-center self-start rounded-full bg-app-selected px-[18px] text-app-subtext font-medium text-app-text outline-none transition-colors hover:bg-app-border focus-visible:ring-2 focus-visible:ring-app-accent">
              {m.ai_chat_setup_ai()}
            </Link>
          </>
        )}
      </ChatCard>
    );
  }
  if (isError) {
    return (
      <ChatCard className={className}>
        <p role="alert" className="text-status-danger wrap-anywhere">{historyError instanceof Error ? historyError.message : m.common_error()}</p>
      </ChatCard>
    );
  }
  if (!isSuccess || (!!compactThreadId && !runStatusFetched)) {
    return <ChatCard className={className}><p>{m.common_loading()}</p></ChatCard>;
  }
  return (
    <ChatPanelThread
      key={`${remountKey ?? ""}:${effectiveGen}:${clearVersion}:${regenerateVersion}`}
      kind={kind}
      initialMessages={history ?? []}
      api={api}
      onFinish={() => {
        onFinish?.();
        onChanged?.();
      }}
      closed={closed}
      headerActions={headerActions}
      onChanged={onChanged}
      onHeadChecked={onHeadChecked}
      onRunningChange={onRunningChange}
      components={components}
      className={className}
      extraBody={extraBody}
      keyTerms={keyTerms}
      composerText={composerText}
      onComposerTextUsed={onComposerTextUsed}
      compactThreadId={compactThreadId}
      historyQueryKey={fullHistoryQueryKey}
      generations={generations}
      viewingGen={effectiveGen}
      activeGen={activeGen}
      activeThreadId={activeThreadId}
      resumableThreadId={resumableThreadId}
      onViewGen={setViewingGen}
      onForked={(newGen) => {
        void queryClient.invalidateQueries({ queryKey: historyQueryKey });
        setViewingGen(newGen);
      }}
      onRegenerate={readOnly || !activeThreadId || runStatus?.status === "active" ? undefined : regenerateChat}
      regenerateMessageId={regenerateMessageId}
      onSubmitted={() => setRegenerateMessageId(undefined)}
      readOnly={readOnly}
      inputDisabled={inputDisabled}
      imageDisabled={visionCapability !== "supported"}
      imageNotice={visionCapability === "unsupported" ? m.ai_chat_image_unsupported() : visionCapability === "unknown" ? m.ai_chat_image_unverified() : undefined}
      onRemoveFailedTurn={removeFailedTurn}
      onClearChat={() => void clearChat()}
      modelPicker={readOnly ? undefined : <ChatModelSwitcher />}
    />
  );
}
