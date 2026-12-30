"use client";

import { AssistantRuntimeProvider, useAui, useAuiState } from "@assistant-ui/react";
import { AssistantChatTransport, createResumableSessionStorage, useChatRuntime } from "@assistant-ui/react-ai-sdk";
import { useQueryClient } from "@tanstack/react-query";
import type { UIMessage } from "ai";
import { Maximize2, Minimize2, MoreHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Thread, type ThreadProps } from "../assistant-ui/thread";
import { downloadResponse } from "@raceiq/client-platform/media/lap-export";
import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { Button } from "@raceiq/client-ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { TooltipProvider } from "@raceiq/client-ui/tooltip";
import { compactChatThread } from "../rpc";
import { cn } from "@raceiq/frontend-pure/class-names";

import { CHAT_CARD, CHAT_TITLE } from "./chat-card";
import type { ChatGeneration } from "./chat-history";
import { TokenUsageFooter } from "./token-usage";
import { VoiceProvider } from "./voice/voice-context";

/** Text to put in the message box, never sent by itself. A new `id` fills the box again. */
export interface ComposerText {
  id: string;
  text: string;
}

function PendingRegeneration({ messageId, onSubmitted }: { messageId?: string; onSubmitted: () => void }) {
  const aui = useAui();
  const started = useRef(false);
  useEffect(() => {
    if (!messageId || started.current) return;
    started.current = true;
    aui.thread().startRun({ parentId: messageId });
    onSubmitted();
  }, [aui, messageId, onSubmitted]);
  return null;
}

function PendingComposerText({ pending, onUsed }: { pending?: ComposerText | null; onUsed?: () => void }) {
  const aui = useAui();
  const marker = useRef<HTMLSpanElement>(null);
  const usedId = useRef<string>(undefined);
  useEffect(() => {
    if (!pending || usedId.current === pending.id) return;
    usedId.current = pending.id;
    const composer = aui.composer();
    const { text } = composer.getState();
    composer.setText(text ? `${text}\n${pending.text}` : pending.text);
    marker.current?.parentElement?.querySelector<HTMLTextAreaElement>(".aui-composer-input")?.focus();
    onUsed?.();
  }, [aui, pending, onUsed]);
  return <span ref={marker} hidden />;
}

function ChatActions({ onCopy, onExport, exportDisabled, onClear, onCompact, compacting }: {
  onCopy: () => void;
  onExport: () => void;
  exportDisabled: boolean;
  onClear: () => void;
  onCompact?: () => void;
  compacting: boolean;
}) {
  const isRunning = useAuiState((s) => s.thread.isRunning);
  return (
    <DropdownMenu
      trigger={
        <Button type="button" variant="app-ghost" size="icon" className="size-9 !rounded-full text-app-text-muted hover:bg-app-selected hover:text-app-text pointer-coarse:size-11" title={m.ai_chat_actions()} aria-label={m.ai_chat_actions()}>
          <MoreHorizontal className="size-[17px]" />
        </Button>
      }
      items={[
        { key: "copy", label: m.ai_chat_copy_json(), onClick: onCopy },
        { key: "export", label: m.ai_chat_export_json(), onClick: onExport, disabled: exportDisabled },
        ...(onCompact ? [{ key: "compact", label: m.ai_chat_compact_new_chat(), title: m.ai_chat_compact_title(), onClick: onCompact, disabled: compacting || isRunning }] : []),
        { key: "clear", label: m.ai_chat_clear(), onClick: onClear },
      ]}
    />
  );
}

function ChatActionStatus({ exportError, compacting, compactError }: { exportError: boolean; compacting: boolean; compactError: string | null }) {
  return (
    <>
      {exportError && <div role="alert" className="shrink-0 px-5 py-1 text-status-danger">{m.ai_chat_export_failed()}</div>}
      {compacting && <div role="status" className="shrink-0 px-5 py-1 text-app-text-muted">{m.ai_chat_compacting()}</div>}
      {compactError && <div role="alert" className="shrink-0 px-5 py-1 text-status-danger">{compactError}</div>}
    </>
  );
}

function RunningObserver({ onChange }: { onChange: (running: boolean) => void }) {
  const isRunning = useAuiState((state) => state.thread.isRunning);
  useEffect(() => {
    onChange(isRunning);
    return () => onChange(false);
  }, [isRunning, onChange]);
  return null;
}

async function reportsStaleHead(api: string, response: Response): Promise<boolean> {
  if (response.status !== 409 || !api.startsWith("/api/experiments/") || !api.endsWith("/chat")) return false;
  const body = await response.clone().json().catch(() => null) as { code?: string } | null;
  return body?.code === "stale_experiment_head" || body?.code === "experiment_chat_run_branch_conflict";
}

function useChatFetch({ api, onChanged, onHeadChecked }: { api: string; onChanged?: () => void; onHeadChecked?: (stale: boolean) => void }) {
  const [headStale, setHeadStale] = useState(false);
  const fetchChat = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    setHeadStale(false);
    const response = await authenticatedFetch(input, init);
    if (await reportsStaleHead(api, response)) {
      setHeadStale(true);
      onHeadChecked?.(true);
    }
    if (response.ok && init?.method === "POST") {
      onHeadChecked?.(false);
      onChanged?.();
    }
    return response;
  }, fetch);
  return { fetchChat, headStale };
}

function chatTransport(options: { api: string; body: () => Record<string, unknown>; fetch: typeof globalThis.fetch }, resumableThreadId: string | undefined) {
  if (!resumableThreadId) return new AssistantChatTransport(options);
  return new AssistantChatTransport({
    ...options,
    resumable: {
      storage: createResumableSessionStorage({ key: `chat-resume-${resumableThreadId}` }),
      resumeApi: () => `/api/chats/${encodeURIComponent(resumableThreadId)}/run/stream`,
    },
  });
}

function errorText(body: unknown): string | undefined {
  return body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : undefined;
}

function useCompactChat({ threadId, historyQueryKey, isRunning, onForked }: { threadId: string | undefined; historyQueryKey: unknown[]; isRunning: () => boolean; onForked: (newGen: number) => void }) {
  const queryClient = useQueryClient();
  const [compacting, setCompacting] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);

  const compactChat = async () => {
    if (!threadId || compacting || isRunning()) return;
    setCompacting(true);
    setCompactError(null);
    try {
      const res = await compactChatThread(threadId);
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => ({}));
        setCompactError(errorText(body) ?? m.ai_chat_compact_failed());
        return;
      }
      const body = (await res.json()) as { generation: number };
      await queryClient.invalidateQueries({ queryKey: ["chat-generations", threadId] });
      await queryClient.invalidateQueries({ queryKey: historyQueryKey.slice(0, -1) });
      onForked(body.generation);
    } catch {
      setCompactError(m.ai_chat_compact_failed());
    } finally {
      setCompacting(false);
    }
  };

  return { compacting, compactError, compactChat };
}

function useExportChat(threadId: string | undefined) {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);

  const exportChat = async () => {
    if (!threadId || exporting) return;
    setExporting(true);
    setExportError(false);
    try {
      const response = await fetch(`/api/chats/${encodeURIComponent(threadId)}/export`);
      if (!response.ok) throw new Error(m.ai_chat_export_failed());
      await downloadResponse(response, `${threadId}-chat.json`);
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  };

  return { exporting, exportError, exportChat };
}

function FullscreenButton({ fullscreen, onToggle }: { fullscreen: boolean; onToggle: () => void }) {
  const label = fullscreen ? m.ai_chat_close_fullscreen() : m.ai_chat_open_fullscreen();
  return (
    <Button
      type="button"
      variant="app-ghost"
      size="icon"
      className="size-9 !rounded-full text-app-text-muted hover:bg-app-selected hover:text-app-text pointer-coarse:size-11"
      onClick={onToggle}
      title={label}
      aria-label={label}
    >
      {fullscreen ? <Minimize2 className="size-[17px]" /> : <Maximize2 className="size-[17px]" />}
    </Button>
  );
}

export function ChatPanelThread({
  kind,
  api,
  initialMessages,
  onFinish,
  onRunningChange,
  components,
  className,
  extraBody,
  compactThreadId,
  historyQueryKey,
  generations,
  viewingGen,
  activeGen,
  activeThreadId,
  resumableThreadId,
  onViewGen,
  onForked,
  onRegenerate,
  regenerateMessageId,
  onSubmitted,
  readOnly,
  inputDisabled,
  onClearChat,
  imageDisabled,
  imageNotice,
  onRemoveFailedTurn,
  modelPicker,
  keyTerms = [],
  closed,
  headerActions,
  onChanged,
  onHeadChecked,
  composerText,
  onComposerTextUsed,
}: {
  kind: ThreadProps["kind"];
  api: string;
  initialMessages: UIMessage[];
  onFinish?: () => void;
  onRunningChange?: (running: boolean) => void;
  components?: ThreadProps["components"];
  className?: string;
  /** A function is read at send time, for bodies that track live editor state. */
  extraBody?: Record<string, unknown> | (() => Record<string, unknown>);
  compactThreadId?: string;
  historyQueryKey: unknown[];
  generations: ChatGeneration[];
  viewingGen: number;
  activeGen: number;
  activeThreadId?: string;
  /** Set only when a run was already active as the chat opened. */
  resumableThreadId?: string;
  onViewGen: (gen: number) => void;
  onForked: (newGen: number) => void;
  onRegenerate?: (messageId: string, prompt: string) => void;
  regenerateMessageId?: string;
  onSubmitted: () => void;
  readOnly: boolean;
  inputDisabled?: boolean;
  imageDisabled: boolean;
  imageNotice?: string;
  onRemoveFailedTurn: (messageId: string) => Promise<void>;
  onClearChat: () => void;
  modelPicker?: React.ReactNode;
  keyTerms?: string[];
  closed?: React.ReactNode;
  headerActions?: React.ReactNode;
  onChanged?: () => void;
  onHeadChecked?: (stale: boolean) => void;
  composerText?: ComposerText | null;
  onComposerTextUsed?: () => void;
}) {
  const isClosed = closed !== undefined;
  const isLocked = readOnly || !!inputDisabled;
  const { fetchChat, headStale } = useChatFetch({ api, onChanged, onHeadChecked });
  const voiceActiveRef = useRef(() => false);
  const body = () => {
    const base = typeof extraBody === "function" ? extraBody() : extraBody;
    return voiceActiveRef.current() ? { ...base, voice: true } : { ...base };
  };
  const transport = chatTransport({ api, body, fetch: fetchChat }, resumableThreadId);
  const runtime = useChatRuntime({
    messages: initialMessages,
    transport,
    onFinish,
  });
  const { compacting, compactError, compactChat } = useCompactChat({ threadId: compactThreadId, historyQueryKey, isRunning: () => runtime.thread.getState().isRunning, onForked });
  const [fullscreen, setFullscreen] = useState(false);
  const { exporting, exportError, exportChat } = useExportChat(compactThreadId);

  const copyChat = () => {
    void (async () => {
      try {
        const url = new URL(api, window.location.origin);
        url.searchParams.set("export", "1");
        url.searchParams.set("gen", String(viewingGen));
        const response = await fetch(url);
        if (!response.ok) throw new Error(m.ai_chat_export_failed());
        const data = (await response.json()) as { messages?: unknown[] };
        await navigator.clipboard.writeText(JSON.stringify({ messages: data.messages ?? [] }, null, 2));
      } catch {
        // Clipboard and export failures leave chat state unchanged.
      }
    })();
  };

  const surfaceClassName = cn(CHAT_CARD, "text-app-label [&_svg:not([class*='size-'])]:size-3.5");
  const chatSurface = (
    <>
      {headStale && (
        <div role="alert" className="mx-5 mb-2 shrink-0 rounded-xl bg-status-warning/10 px-3 py-2 text-app-label text-status-warning">
          {m.ai_chat_experiment_head_stale()}
        </div>
      )}
      <div className="flex min-h-9 shrink-0 items-center justify-between gap-2 px-5">
        <h2 className={CHAT_TITLE}>{m.ai_chat_title()}</h2>
        <div className="-me-2 flex items-center">
          <FullscreenButton fullscreen={fullscreen} onToggle={() => setFullscreen((open) => !open)} />
          <ChatActions
            onCopy={copyChat}
            onExport={() => void exportChat()}
            exportDisabled={!compactThreadId || exporting}
            onClear={onClearChat}
            onCompact={compactThreadId && !isClosed ? () => void compactChat() : undefined}
            compacting={compacting}
          />
          {headerActions}
        </div>
      </div>
      <ChatActionStatus exportError={exportError} compacting={compacting} compactError={compactError} />
      {readOnly && (
        <div className="mx-5 mt-2 shrink-0 rounded-xl bg-status-warning/10 px-3 py-2 text-app-label text-status-warning">
          {m.ai_chat_read_only_notice()}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        <PendingRegeneration messageId={regenerateMessageId} onSubmitted={onSubmitted} />
        <PendingComposerText pending={isLocked ? null : composerText} onUsed={onComposerTextUsed} />
        <Thread kind={kind} components={components} inputDisabled={compacting || isLocked} imageDisabled={imageDisabled} imageNotice={imageNotice} closed={closed} onRegenerate={readOnly || isClosed ? undefined : onRegenerate} onRemoveFailedTurn={async (messageId) => {
          await onRemoveFailedTurn(messageId);
          await runtime.thread.deleteMessage(messageId);
        }} />
      </div>
      {(!isClosed || generations.length > 1) && (
        <TokenUsageFooter
          generations={generations}
          viewingGen={viewingGen}
          activeGen={activeGen}
          onViewGen={onViewGen}
          start={isClosed ? undefined : modelPicker}
        />
      )}
    </>
  );

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {onRunningChange && <RunningObserver onChange={onRunningChange} />}
      <TooltipProvider>
        <VoiceProvider
          runtime={runtime}
          api={api}
          keyTerms={keyTerms}
          disabled={compacting || isLocked || isClosed}
          activeRef={voiceActiveRef}
          cancelServerRun={async () => {
            if (activeThreadId) await authenticatedFetch(`/api/chats/${encodeURIComponent(activeThreadId)}/run/cancel`, { method: "POST", signal: AbortSignal.timeout(5000) });
          }}
        >
        {fullscreen ? (
          <Dialog open onOpenChange={setFullscreen}>
            <DialogContent layout="fullscreen" showCloseButton={false} overlayClassName="bg-app-bg/60" className={surfaceClassName}>
              <DialogHeader className="sr-only">
                <DialogTitle>{m.ai_chat_title()}</DialogTitle>
              </DialogHeader>
              {chatSurface}
            </DialogContent>
          </Dialog>
        ) : (
          <div className={cn(surfaceClassName, "h-full", className)}>{chatSurface}</div>
        )}
        </VoiceProvider>
      </TooltipProvider>
    </AssistantRuntimeProvider>
  );
}
