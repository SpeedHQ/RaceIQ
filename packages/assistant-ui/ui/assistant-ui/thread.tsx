"use client";

import { type AssistantState, AuiIf, ThreadPrimitive } from "@assistant-ui/react";
import { ArrowDownIcon } from "lucide-react";
import type { FC } from "react";
import { EmptyChat } from "./empty-chat";
import { ThreadFollowupSuggestions } from "./follow-up-suggestions";
import { TooltipIconButton } from "./tooltip-icon-button";
import { Composer } from "./thread-composer";
import { ClosedContext, EMPTY_COMPONENTS, ImageDisabledContext, ImageNoticeContext, InputDisabledContext, RegenerateContext, RemoveFailedTurnContext, ThreadComponentsContext, type ThreadProps } from "./thread-context";
import { ThreadMessage } from "./thread-message";
import { PartialQuestion } from "../ai-chat/voice/voice-bar";
import { m } from "@raceiq/client-platform/messages";


export type { ThreadProps };

const isNewChatView = (s: AssistantState) => s.thread.messages.length === 0 && (!s.thread.isLoading || s.threads.isLoading);

export const Thread: FC<ThreadProps> = ({ kind, components = EMPTY_COMPONENTS, inputDisabled = false, imageDisabled = false, imageNotice, closed, onRegenerate, onRemoveFailedTurn }) => {
  return (
    <ThreadComponentsContext.Provider value={components}>
      <RegenerateContext.Provider value={onRegenerate}>
        <RemoveFailedTurnContext.Provider value={onRemoveFailedTurn}>
          <ImageDisabledContext.Provider value={imageDisabled}>
            <ImageNoticeContext.Provider value={imageNotice}>
              <InputDisabledContext.Provider value={inputDisabled}>
                <ClosedContext.Provider value={closed !== undefined}>
                  <ThreadRoot kind={kind} closed={closed} />
                </ClosedContext.Provider>
              </InputDisabledContext.Provider>
            </ImageNoticeContext.Provider>
          </ImageDisabledContext.Provider>
        </RemoveFailedTurnContext.Provider>
      </RegenerateContext.Provider>
    </ThreadComponentsContext.Provider>
  );
};

const ThreadRoot: FC<Pick<ThreadProps, "kind" | "closed">> = ({ kind, closed }) => {
  return (
    <ThreadPrimitive.Root
      className="aui-root aui-thread-root @container flex h-full flex-col bg-app-card"
      style={{
        ["--thread-max-width" as string]: "44rem",
        ["--composer-bg" as string]: "var(--app-card-raised)",
        ["--composer-radius" as string]: "1.5rem",
      }}
    >
      <ThreadPrimitive.Viewport turnAnchor="top" data-slot="aui_thread-viewport" className="relative flex flex-1 flex-col overflow-x-hidden overflow-y-auto motion-safe:scroll-smooth [scrollbar-color:var(--app-border)_transparent] [scrollbar-width:thin]">
        <div className="mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-5 pt-3">
          {closed === undefined && (
            <AuiIf condition={isNewChatView}>
              <EmptyChat kind={kind} />
            </AuiIf>
          )}
          <div data-slot="aui_message-group" className="mb-14 flex min-w-0 flex-col gap-y-7 empty:hidden">
            <ThreadPrimitive.Messages>{() => <ThreadMessage />}</ThreadPrimitive.Messages>
            <PartialQuestion />
          </div>
          <ThreadPrimitive.ViewportFooter
            className="aui-thread-viewport-footer sticky bottom-0 mt-auto flex flex-col gap-3 overflow-visible bg-app-card"
          >
            <ThreadScrollToBottom />
            {closed === undefined ? (
              <>
                <ThreadFollowupSuggestions />
                <Composer />
              </>
            ) : closed}
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

const ThreadScrollToBottom: FC = () => {
  return (
    <ThreadPrimitive.ScrollToBottom
      render={<TooltipIconButton tooltip={m.ai_chat_scroll_to_bottom()} variant="app-ghost" className="aui-thread-scroll-to-bottom absolute -top-11 z-10 size-9 self-center !rounded-full bg-app-selected text-app-text hover:bg-app-border disabled:invisible" />}
    >
      <ArrowDownIcon className="size-4" />
    </ThreadPrimitive.ScrollToBottom>
  );
};
