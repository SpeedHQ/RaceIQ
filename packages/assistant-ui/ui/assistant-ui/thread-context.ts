"use client";

import type { MessagePrimitive, TextMessagePartComponent, ToolCallMessagePartComponent } from "@assistant-ui/react";
import { type ComponentType, createContext, type PropsWithChildren, type ReactNode } from "react";
import type { ChatKind } from "../../contracts";

export type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

type ThreadComponents = {
  AssistantMessage?: ComponentType | undefined;
  Text?: TextMessagePartComponent | undefined;
  ToolFallback?: ToolCallMessagePartComponent | undefined;
  ToolGroup?: ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>> | undefined;
  ReasoningGroup?: ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>> | undefined;
};

export type ThreadProps = {
  kind: ChatKind;
  components?: ThreadComponents | undefined;
  inputDisabled?: boolean | undefined;
  imageDisabled?: boolean | undefined;
  imageNotice?: string | undefined;
  /** Replaces the message box and every action that would send something. */
  closed?: ReactNode;
  onRegenerate?: ((messageId: string, prompt: string) => void) | undefined;
  onRemoveFailedTurn?: ((messageId: string) => Promise<void>) | undefined;
};

export const EMPTY_COMPONENTS: ThreadComponents = {};
export const ThreadComponentsContext = createContext<ThreadComponents>(EMPTY_COMPONENTS);
export const RegenerateContext = createContext<((messageId: string, prompt: string) => void) | undefined>(undefined);
export const ClosedContext = createContext(false);
export const InputDisabledContext = createContext(false);
export const ImageDisabledContext = createContext(false);
export const ImageNoticeContext = createContext<string | undefined>(undefined);
export const RemoveFailedTurnContext = createContext<((messageId: string) => Promise<void>) | undefined>(undefined);
