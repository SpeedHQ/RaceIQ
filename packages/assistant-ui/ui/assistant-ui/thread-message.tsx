"use client";

import { ActionBarMorePrimitive, ActionBarPrimitive, AuiIf, BranchPickerPrimitive, ErrorPrimitive, groupPartByType, MessagePrimitive, useAuiState } from "@assistant-ui/react";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, DownloadIcon, MoreHorizontalIcon, PencilIcon, RefreshCwIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { type FC, useContext, useMemo } from "react";
import { SentenceSplitter } from "../ai-chat/voice/sentences";
import { useVoiceControls } from "../ai-chat/voice/voice-context";
import { UserMessageAttachments } from "./attachment";
import { MarkdownText } from "./markdown-text";
import { ChatCornerActionsProvider, ChatCornerActionsTool } from "./chat-corner-actions";
import { ToolGroupContent, ToolGroupRoot, ToolGroupTrigger } from "./tool-group";
import { TooltipIconButton } from "./tooltip-icon-button";

import { cn } from "@raceiq/frontend-pure/class-names";
import { EditComposer } from "./thread-composer";
import { RegenerateContext, ThreadComponentsContext } from "./thread-context";
import { ReasoningGroupFallback, ReasoningPart, ReasoningTimeLabel } from "./thread-reasoning";
import { useAssistantUiHost } from "../host";



export const ThreadMessage: FC = () => {
  const { AssistantMessage: AssistantMessageComponent = AssistantMessage } = useContext(ThreadComponentsContext);
  const role = useAuiState((s) => s.message.role);
  const isEditing = useAuiState((s) => s.message.composer.isEditing);
  if (isEditing) return <EditComposer />;
  if (role === "user") return <UserMessage />;
  return <AssistantMessageComponent />;
};

const MessageError: FC = () => {
  const { m, localizeChatGptRecovery } = useAssistantUiHost();
  const error = useAuiState((s) => {
    const status = s.message.status as { type?: string; reason?: string; error?: unknown } | undefined;
    if (status?.type !== "incomplete" || status.reason !== "error") return "";
    if (typeof status.error === "string") return status.error;
    if (status.error && typeof status.error === "object" && "message" in status.error && typeof status.error.message === "string") return status.error.message;
    return "";
  });
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-sm">
        <p className="aui-message-error-message">{localizeChatGptRecovery(error) ?? m.ai_chat_request_failed_recovery()}</p>
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

const AssistantMessage: FC = () => {
  const { m } = useAssistantUiHost();
  const { Text: TextComponent, ToolFallback: ToolFallbackComponent = ChatCornerActionsTool, ToolGroup, ReasoningGroup } = useContext(ThreadComponentsContext);
  const message = useAuiState((state) => state.message);
  const ACTION_BAR_PT = "pt-1.5";
  const ACTION_BAR_HEIGHT = `min-h-7.5 ${ACTION_BAR_PT}`;
  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-7.5 pb-7.5 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <ChatCornerActionsProvider>
      <div data-slot="aui_assistant-message-content" className="text-foreground px-2 leading-relaxed wrap-break-word">
        <ReasoningTimeLabel />
        <MessagePrimitive.GroupedParts groupBy={groupPartByType({ reasoning: [], "tool-call": ["group-chainOfThought", "group-tool"], "standalone-tool-call": [] })}>
          {({ part, children }) => {
            switch (part.type) {
              case "group-chainOfThought":
                return <div data-slot="aui_chain-of-thought">{children}</div>;
              case "group-tool": {
                const visibleCount = part.indices.filter((index) => {
                  const content = message.content[index];
                  return !(content?.type === "tool-call" && content.toolName === "corner_actions");
                }).length;
                if (visibleCount === 0) return <>{children}</>;
                if (ToolGroup) return <ToolGroup group={part}>{children}</ToolGroup>;
                return (
                  <ToolGroupRoot variant="ghost">
                    <ToolGroupTrigger count={visibleCount} active={part.status.type === "running"} />
                    <ToolGroupContent>{children}</ToolGroupContent>
                  </ToolGroupRoot>
                );
              }
              case "group-reasoning":
                return ReasoningGroup ? <ReasoningGroup group={part}>{children}</ReasoningGroup> : <ReasoningGroupFallback group={part}>{children}</ReasoningGroupFallback>;
              case "text":
                return TextComponent ? <TextComponent {...part} /> : <MarkdownText />;
              case "reasoning":
                return (
                  <ReasoningPart>
                    <MarkdownText />
                  </ReasoningPart>
                );
              case "tool-call":
                return part.toolUI ?? <ToolFallbackComponent {...part} />;
              case "data":
                return part.dataRendererUI;
              case "indicator":
                return (
                  <span
                    data-slot="aui_assistant-message-indicator"
                    role="status"
                    className="animate-pulse font-sans inline-flex items-center gap-1.5 text-app-text-muted"
                    aria-label={m.ai_chat_assistant_working()}
                  >
                    {"●"}
                    <span>{m.ai_chat_engineer_working()}</span>
                  </span>
                );
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
        <MessageError />
      </div>
      <div data-slot="aui_assistant-message-footer" className={cn("ms-2 flex items-center", ACTION_BAR_HEIGHT)}>
        <BranchPicker />
        <AssistantActionBar />
      </div>
      </ChatCornerActionsProvider>
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC = () => {
  const { m } = useAssistantUiHost();
  return (
    <ActionBarPrimitive.Root hideWhenRunning autohide="not-last" className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200">
      <ActionBarPrimitive.Copy render={<TooltipIconButton tooltip={m.ai_chat_copy()} />}>
        <AuiIf condition={(s) => s.message.isCopied}>
          <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
        </AuiIf>
        <AuiIf condition={(s) => !s.message.isCopied}>
          <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
        </AuiIf>
      </ActionBarPrimitive.Copy>
      <PlayReplyButton />
      <ActionBarPrimitive.Reload render={<TooltipIconButton tooltip={m.ai_chat_refresh()} />}>
        <RefreshCwIcon />
      </ActionBarPrimitive.Reload>
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger render={<TooltipIconButton tooltip={m.ai_chat_more()} />}>
          <MoreHorizontalIcon />
        </ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="aui-action-bar-more-content bg-popover/95 text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-xl border p-1.5 shadow-lg backdrop-blur-sm"
        >
          <ActionBarPrimitive.ExportMarkdown
            render={
              <ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none" />
            }
          >
            <DownloadIcon className="size-4" />
            {m.ai_chat_export_markdown()}
          </ActionBarPrimitive.ExportMarkdown>
        </ActionBarMorePrimitive.Content>
      </ActionBarMorePrimitive.Root>
    </ActionBarPrimitive.Root>
  );
};

const PlayReplyButton: FC = () => {
  const { m } = useAssistantUiHost();
  const voice = useVoiceControls();
  const id = useAuiState((s) => s.message.id);
  const text = useAuiState((s) => s.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n"));
  const sentences = useMemo(() => new SentenceSplitter().push(text, true), [text]);
  if (!voice || !sentences.length) return null;
  const { session, snapshot } = voice;
  const playing = snapshot.replayId === id;
  return (
    <TooltipIconButton
      tooltip={playing ? m.ai_chat_stop_reply() : m.ai_chat_play_reply()}
      disabled={snapshot.phase === "loading"}
      onClick={() => (playing ? session.stopReplay() : session.replay(id, sentences))}
    >
      {playing ? <SquareIcon /> : <Volume2Icon />}
    </TooltipIconButton>
  );
};

const UserMessage: FC = () => (
  <MessagePrimitive.Root
    data-slot="aui_user-message-root"
    className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto] [&:where(>*)]:col-start-2"
    data-role="user"
  >
    <UserMessageAttachments />
    <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
      <div className="aui-user-message-content peer bg-muted text-foreground rounded-xl px-4 py-2 wrap-break-word empty:hidden">
        <MessagePrimitive.Parts />
      </div>
      <div className="aui-user-action-bar-wrapper absolute start-0 top-1/2 -translate-x-full -translate-y-1/2 pe-2 peer-empty:hidden rtl:translate-x-full">
        <UserActionBar />
      </div>
    </div>
    <BranchPicker data-slot="aui_user-branch-picker" className="col-span-full col-start-1 row-start-3 -me-1 justify-end" />
  </MessagePrimitive.Root>
);


const UserActionBar: FC = () => {
  const { m } = useAssistantUiHost();
  const onRegenerate = useContext(RegenerateContext);
  const message = useAuiState((s) => s.message);
  const prompt = message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
  return (
    <ActionBarPrimitive.Root hideWhenRunning autohide="not-last" className="aui-user-action-bar-root flex flex-col items-end">
      {onRegenerate && (
        <TooltipIconButton tooltip={m.ai_chat_regenerate()} className="aui-user-action-regenerate" onClick={() => onRegenerate(message.id, prompt)} aria-label={m.ai_chat_regenerate()}>
          <RefreshCwIcon />
        </TooltipIconButton>
      )}
      <ActionBarPrimitive.Edit render={<TooltipIconButton tooltip={m.ai_chat_edit()} className="aui-user-action-edit" />}>
        <PencilIcon />
      </ActionBarPrimitive.Edit>
    </ActionBarPrimitive.Root>
  );
};

const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({ className, ...rest }) => {
  const { m } = useAssistantUiHost();
  return (
    <BranchPickerPrimitive.Root hideWhenSingleBranch className={cn("aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs", className)} {...rest}>
      <BranchPickerPrimitive.Previous render={<TooltipIconButton tooltip={m.ai_chat_previous()} />}>
        <ChevronLeftIcon />
      </BranchPickerPrimitive.Previous>
      <span className="aui-branch-picker-state font-medium">
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next render={<TooltipIconButton tooltip={m.ai_chat_next()} />}>
        <ChevronRightIcon />
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};
