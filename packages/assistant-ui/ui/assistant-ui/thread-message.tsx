"use client";

import { ActionBarMorePrimitive, ActionBarPrimitive, AuiIf, BranchPickerPrimitive, ErrorPrimitive, groupPartByType, MessagePrimitive, type ToolCallMessagePartComponent, type ToolCallMessagePartProps, useAuiState } from "@assistant-ui/react";
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon, CopyIcon, DownloadIcon, Loader2Icon, MoreHorizontalIcon, PencilIcon, RefreshCwIcon, SquareIcon, Volume2Icon } from "lucide-react";
import { type FC, type ReactNode, useContext, useMemo } from "react";
import { SentenceSplitter } from "../ai-chat/voice/sentences";
import { useVoiceControls } from "../ai-chat/voice/voice-context";
import { UserMessageAttachments } from "./attachment";
import { MarkdownText } from "./markdown-text";
import { ToolFallback } from "./tool-fallback";
import { ToolCalls } from "./tool-group";
import { resolveToolWidget } from "./tool-widgets/resolve-tool-widget";
import { ToolWidget } from "./tool-widgets/tool-widget";
import { TooltipIconButton } from "./tooltip-icon-button";

import { cn } from "@raceiq/frontend-pure/class-names";
import { EditComposer } from "./thread-composer";
import { ClosedContext, RegenerateContext, ThreadComponentsContext } from "./thread-context";
import { ReasoningGroupFallback, ReasoningPart, ReasoningTimeLabel } from "./thread-reasoning";
import { m } from "@raceiq/client-platform/messages";
import { localizeChatGptRecovery } from "@raceiq/client-platform/settings/chatgpt-recovery";



export const ThreadMessage: FC = () => {
  const { AssistantMessage: AssistantMessageComponent = AssistantMessage } = useContext(ThreadComponentsContext);
  const role = useAuiState((s) => s.message.role);
  const isEditing = useAuiState((s) => s.message.composer.isEditing);
  if (isEditing) return <EditComposer />;
  if (role === "user") return <UserMessage />;
  return <AssistantMessageComponent />;
};

const MessageError: FC = () => {
  const error = useAuiState((s) => {
    const status = s.message.status as { type?: string; reason?: string; error?: unknown } | undefined;
    if (status?.type !== "incomplete" || status.reason !== "error") return "";
    if (typeof status.error === "string") return status.error;
    if (status.error && typeof status.error === "object" && "message" in status.error && typeof status.error.message === "string") return status.error.message;
    return "";
  });
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-app-label">
        <p className="aui-message-error-message">{localizeChatGptRecovery(error) ?? m.ai_chat_request_failed_recovery()}</p>
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

// Saved chats still hold calls to this hidden tool; it must never show up as a tool step.
const RETIRED_CORNER_TOOL = "corner_actions";

const groupByType = groupPartByType<`group-${string}`>({ reasoning: [], "tool-call": ["group-chainOfThought", "group-tool"], "standalone-tool-call": [] });

/** A tool call with a card leaves the collapsed tool group, so the driver sees the card in the reply. */
const groupMessagePart: typeof groupByType = (part, context) => (part.type === "tool-call" && resolveToolWidget(part) ? [] : groupByType(part, context));

type ToolCallPartProps = {
  part: ToolCallMessagePartProps & { toolUI?: ReactNode };
  /** A chat with its own tool rows, such as race planning; it shows no cards. */
  CustomFallback: ToolCallMessagePartComponent | undefined;
};

const ToolCallPart: FC<ToolCallPartProps> = ({ part, CustomFallback }) => {
  if (part.toolName === RETIRED_CORNER_TOOL) return null;
  const widget = CustomFallback ? null : resolveToolWidget(part);
  if (widget) return <ToolWidget widget={widget} />;
  const Fallback = CustomFallback ?? ToolFallback;
  return part.toolUI ?? <Fallback {...part} />;
};

const AssistantMessage: FC = () => {
  const { Text: TextComponent, ToolFallback: CustomToolFallback, ToolGroup, ReasoningGroup } = useContext(ThreadComponentsContext);
  const message = useAuiState((state) => state.message);
  const ACTION_BAR_PT = "pt-1.5";
  const ACTION_BAR_HEIGHT = `min-h-9.5 ${ACTION_BAR_PT}`;
  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-9.5 pb-9.5 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <div data-slot="aui_assistant-message-content" className="min-w-0 text-app-subtext leading-relaxed text-app-text-secondary wrap-anywhere">
        <ReasoningTimeLabel />
        <MessagePrimitive.GroupedParts groupBy={CustomToolFallback ? groupByType : groupMessagePart}>
          {({ part, children }) => {
            switch (part.type) {
              case "group-chainOfThought":
                return <div data-slot="aui_chain-of-thought">{children}</div>;
              case "group-tool": {
                const visibleCount = part.indices.filter((index) => {
                  const content = message.content[index];
                  return !(content?.type === "tool-call" && content.toolName === RETIRED_CORNER_TOOL);
                }).length;
                if (visibleCount === 0) return null;
                if (ToolGroup) return <ToolGroup group={part}>{children}</ToolGroup>;
                return <ToolCalls indices={part.indices} count={visibleCount}>{children}</ToolCalls>;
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
                return <ToolCallPart part={part} CustomFallback={CustomToolFallback} />;
              case "data":
                return part.dataRendererUI;
              case "indicator":
                return (
                  <span
                    data-slot="aui_assistant-message-indicator"
                    role="status"
                    className="inline-flex items-center gap-2 text-app-detail text-app-text-muted"
                    aria-label={m.ai_chat_assistant_working()}
                  >
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-app-text-muted motion-safe:animate-pulse" />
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
      <div data-slot="aui_assistant-message-footer" className={cn("flex items-center", ACTION_BAR_HEIGHT)}>
        <BranchPicker />
        <AssistantActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC = () => {
  const closed = useContext(ClosedContext);
  return (
    <ActionBarPrimitive.Root hideWhenRunning autohide="not-last" className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-2 flex duration-200 [&_button]:size-8 [&_button]:!rounded-full [&_button]:text-app-text-muted [&_button:hover]:bg-app-selected [&_button:hover]:text-app-text pointer-coarse:[&_button]:size-11">
      <ActionBarPrimitive.Copy render={<TooltipIconButton tooltip={m.ai_chat_copy()} />}>
        <AuiIf condition={(s) => s.message.isCopied}>
          <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
        </AuiIf>
        <AuiIf condition={(s) => !s.message.isCopied}>
          <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
        </AuiIf>
      </ActionBarPrimitive.Copy>
      {!closed && (
        <>
          <PlayReplyButton />
          <ActionBarPrimitive.Reload render={<TooltipIconButton tooltip={m.ai_chat_refresh()} />}>
            <RefreshCwIcon />
          </ActionBarPrimitive.Reload>
        </>
      )}
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger render={<TooltipIconButton tooltip={m.ai_chat_more()} />}>
          <MoreHorizontalIcon />
        </ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="aui-action-bar-more-content bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-lg border border-app-border p-1"
        >
          <ActionBarPrimitive.ExportMarkdown
            render={
              <ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-app-label outline-none select-none" />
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
  const voice = useVoiceControls();
  const id = useAuiState((s) => s.message.id);
  const text = useAuiState((s) => s.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n"));
  const sentences = useMemo(() => new SentenceSplitter().push(text, true), [text]);
  if (!voice || !sentences.length) return null;
  const { session, snapshot } = voice;
  const playing = snapshot.replayId === id;
  const preparing = playing && snapshot.preparing;
  return (
    <TooltipIconButton
      tooltip={playing ? m.ai_chat_stop_reply() : m.ai_chat_play_reply()}
      aria-busy={preparing}
      disabled={snapshot.phase === "loading"}
      onClick={() => (playing ? session.stopReplay() : session.replay(id, sentences))}
    >
      {preparing ? <Loader2Icon className="motion-safe:animate-spin" /> : playing ? <SquareIcon /> : <Volume2Icon />}
    </TooltipIconButton>
  );
};

const UserMessage: FC = () => (
  <MessagePrimitive.Root
    data-slot="aui_user-message-root"
    className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(max(48px,14%),1fr)_auto] content-start gap-y-2 duration-150 [contain-intrinsic-size:auto_200px] [content-visibility:auto] [&:where(>*)]:col-start-2"
    data-role="user"
  >
    <UserMessageAttachments />
    <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
      <div className="aui-user-message-content peer rounded-[18px] rounded-br-[5px] bg-app-selected px-[15px] py-[9px] text-app-subtext leading-relaxed text-app-text wrap-anywhere empty:hidden">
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
  const closed = useContext(ClosedContext);
  const onRegenerate = useContext(RegenerateContext);
  const message = useAuiState((s) => s.message);
  const prompt = message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("");
  if (closed) return null;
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
