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
        <Button type="button" variant="app-ghost" size="icon-xs" title={m.ai_chat_actions()} aria-label={m.ai_chat_actions()}>
          <MoreHorizontal />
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
      {exportError && <div role="alert" className="shrink-0 px-2 py-1 text-status-danger">{m.ai_chat_export_failed()}</div>}
      {compacting && <div role="status" className="shrink-0 px-2 py-1 text-app-text-muted">{m.ai_chat_compacting()}</div>}
      {compactError && <div role="alert" className="shrink-0 px-2 py-1 text-status-danger">{compactError}</div>}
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
  headerStart,
  keyTerms = [],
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
  headerStart?: React.ReactNode;
  keyTerms?: string[];
  composerText?: ComposerText | null;
  onComposerTextUsed?: () => void;
}) {
  const [requestError, setRequestError] = useState<unknown>(null);
  const fetchChat = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
    setRequestError(null);
    const response = await authenticatedFetch(input, init);
    if (response.status === 409 && api.startsWith("/api/experiments/") && api.endsWith("/chat")) {
      const body = await response.clone().json().catch(() => null) as { code?: string } | null;
      if (body?.code === "stale_experiment_head" || body?.code === "experiment_chat_run_branch_conflict") {
        setRequestError("stale-experiment-head");
      }
    }
    return response;
  }, fetch);
  const voiceActiveRef = useRef(() => false);
  const body = () => {
    const base = typeof extraBody === "function" ? extraBody() : extraBody;
    return voiceActiveRef.current() ? { ...base, voice: true } : { ...base };
  };
  const transport = resumableThreadId
    ? new AssistantChatTransport({
        api,
        body,
        fetch: fetchChat,
        resumable: {
          storage: createResumableSessionStorage({ key: `chat-resume-${resumableThreadId}` }),
          resumeApi: () => `/api/chats/${encodeURIComponent(resumableThreadId)}/run/stream`,
        },
      })
    : new AssistantChatTransport({
        api,
        body,
        fetch: fetchChat,
      });
  const runtime = useChatRuntime({
    messages: initialMessages,
    transport,
    onFinish,
  });
  const queryClient = useQueryClient();
  const [compacting, setCompacting] = useState(false);
  const [compactError, setCompactError] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(false);

  const compactChat = async () => {
    if (!compactThreadId || compacting || runtime.thread.getState().isRunning) return;
    setCompacting(true);
    setCompactError(null);
    try {
      const res = await compactChatThread(compactThreadId);
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => ({}));
        const error = body && typeof body === "object" && "error" in body && typeof body.error === "string" ? body.error : undefined;
        setCompactError(error ?? m.ai_chat_compact_failed());
        return;
      }
      const body = (await res.json()) as { generation: number };
      await queryClient.invalidateQueries({ queryKey: ["chat-generations", compactThreadId] });
      await queryClient.invalidateQueries({ queryKey: historyQueryKey.slice(0, -1) });
      onForked(body.generation);
    } catch {
      setCompactError(m.ai_chat_compact_failed());
    } finally {
      setCompacting(false);
    }
  };

  const exportChat = async () => {
    if (!compactThreadId || exporting) return;
    setExporting(true);
    setExportError(false);
    try {
      const response = await fetch(`/api/chats/${encodeURIComponent(compactThreadId)}/export`);
      if (!response.ok) throw new Error(m.ai_chat_export_failed());
      await downloadResponse(response, `${compactThreadId}-chat.json`);
    } catch {
      setExportError(true);
    } finally {
      setExporting(false);
    }
  };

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

  const surfaceClassName = "flex min-h-0 flex-col text-app-label [&_svg]:size-3.5";
  const chatSurface = (
    <>
      {requestError === "stale-experiment-head" && (
        <div role="alert" className="shrink-0 border-b border-status-warning/30 bg-status-warning/10 px-2 py-1 text-app-compact text-status-warning">
          {m.ai_chat_experiment_head_stale()}
        </div>
      )}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-app-border px-3 py-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span className={cn("shrink-0 font-semibold text-app-text", fullscreen && "text-app-subtext")}>{m.ai_chat_title()}</span>
          {headerStart}
        </div>
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="app-ghost"
            size="icon-xs"
            onClick={() => setFullscreen((open) => !open)}
            title={fullscreen ? m.ai_chat_close_fullscreen() : m.ai_chat_open_fullscreen()}
            aria-label={fullscreen ? m.ai_chat_close_fullscreen() : m.ai_chat_open_fullscreen()}
          >
            {fullscreen ? <Minimize2 /> : <Maximize2 />}
          </Button>
          <ChatActions
            onCopy={copyChat}
            onExport={() => void exportChat()}
            exportDisabled={!compactThreadId || exporting}
            onClear={onClearChat}
            onCompact={compactThreadId ? () => void compactChat() : undefined}
            compacting={compacting}
          />
        </div>
      </div>
      <ChatActionStatus exportError={exportError} compacting={compacting} compactError={compactError} />
      {readOnly && (
        <div className="shrink-0 border-b border-status-warning/30 bg-status-warning/10 px-2 py-1 text-app-compact text-status-warning">
          {m.ai_chat_read_only_notice()}
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col">
        <PendingRegeneration messageId={regenerateMessageId} onSubmitted={onSubmitted} />
        <PendingComposerText pending={readOnly || inputDisabled ? null : composerText} onUsed={onComposerTextUsed} />
        <Thread kind={kind} components={components} inputDisabled={compacting || readOnly || inputDisabled} imageDisabled={imageDisabled} imageNotice={imageNotice} onRegenerate={readOnly ? undefined : onRegenerate} onRemoveFailedTurn={async (messageId) => {
          await onRemoveFailedTurn(messageId);
          await runtime.thread.deleteMessage(messageId);
        }} />
      </div>
      <TokenUsageFooter
        generations={generations}
        viewingGen={viewingGen}
        activeGen={activeGen}
        onViewGen={onViewGen}
      />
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
          disabled={compacting || readOnly || !!inputDisabled}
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
