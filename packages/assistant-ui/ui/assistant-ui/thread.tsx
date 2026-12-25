"use client";

import { type AssistantState, AuiIf, ThreadPrimitive } from "@assistant-ui/react";
import { ArrowDownIcon } from "lucide-react";
import type { FC } from "react";
import { EmptyChat } from "./empty-chat";
import { ThreadFollowupSuggestions } from "./follow-up-suggestions";
import { TooltipIconButton } from "./tooltip-icon-button";
import { Composer } from "./thread-composer";
import { EMPTY_COMPONENTS, ImageDisabledContext, ImageNoticeContext, InputDisabledContext, RegenerateContext, RemoveFailedTurnContext, type ThreadComponents, ThreadComponentsContext, type ThreadGroupPart, type ThreadProps } from "./thread-context";
import { ThreadMessage } from "./thread-message";
import { useAssistantUiHost } from "../host";


export type { ThreadComponents, ThreadGroupPart, ThreadProps };

const isNewChatView = (s: AssistantState) => s.thread.messages.length === 0 && (!s.thread.isLoading || s.threads.isLoading);

export const Thread: FC<ThreadProps> = ({ kind, components = EMPTY_COMPONENTS, inputDisabled = false, imageDisabled = false, imageNotice, onRegenerate, onRemoveFailedTurn }) => {
  return (
    <ThreadComponentsContext.Provider value={components}>
      <RegenerateContext.Provider value={onRegenerate}>
        <RemoveFailedTurnContext.Provider value={onRemoveFailedTurn}>
          <ImageDisabledContext.Provider value={imageDisabled}>
            <ImageNoticeContext.Provider value={imageNotice}>
              <InputDisabledContext.Provider value={inputDisabled}>
                <ThreadRoot kind={kind} />
              </InputDisabledContext.Provider>
            </ImageNoticeContext.Provider>
          </ImageDisabledContext.Provider>
        </RemoveFailedTurnContext.Provider>
      </RegenerateContext.Provider>
    </ThreadComponentsContext.Provider>
  );
};

const ThreadRoot: FC<Pick<ThreadProps, "kind">> = ({ kind }) => {
  return (
    <ThreadPrimitive.Root
      className="aui-root aui-thread-root bg-background @container flex h-full flex-col"
      style={{
        ["--thread-max-width" as string]: "44rem",
        ["--composer-bg" as string]: "var(--app-surface-alt)",
        ["--composer-radius" as string]: "var(--radius-lg)",
      }}
    >
      <ThreadPrimitive.Viewport turnAnchor="top" data-slot="aui_thread-viewport" className="relative flex flex-1 flex-col overflow-x-auto overflow-y-scroll scroll-smooth">
        <div className="mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-4 pt-4">
          <AuiIf condition={isNewChatView}>
            <EmptyChat kind={kind} />
          </AuiIf>
          <div data-slot="aui_message-group" className="mb-14 flex flex-col gap-y-7 empty:hidden">
            <ThreadPrimitive.Messages>{() => <ThreadMessage />}</ThreadPrimitive.Messages>
          </div>
          <ThreadPrimitive.ViewportFooter
            className="aui-thread-viewport-footer bg-background sticky bottom-0 mt-auto flex flex-col gap-3 overflow-visible pb-3 @md:pb-5"
          >
            <ThreadScrollToBottom />
            <ThreadFollowupSuggestions />
            <Composer />
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

const ThreadScrollToBottom: FC = () => {
  const { m } = useAssistantUiHost();
  return (
    <ThreadPrimitive.ScrollToBottom
      render={<TooltipIconButton tooltip={m.ai_chat_scroll_to_bottom()} variant="app-outline" className="aui-thread-scroll-to-bottom absolute -top-10 z-10 size-7 self-center bg-app-surface-alt hover:bg-app-surface-hover disabled:invisible" />}
    >
      <ArrowDownIcon />
    </ThreadPrimitive.ScrollToBottom>
  );
};
