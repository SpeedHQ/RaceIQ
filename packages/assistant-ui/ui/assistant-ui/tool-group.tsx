"use client";

import { useAuiState, useScrollLock } from "@assistant-ui/react";
import { ChevronDownIcon } from "lucide-react";
import { type CSSProperties, type FC, type PropsWithChildren, useLayoutEffect, useRef, useState } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@raceiq/client-ui/collapsible";
import { toolCallState } from "./tool-call-state";

const ANIMATION_DURATION = 200;

/**
 * The calls of one turn behind an "N calls" line. It opens while the turn runs and closes when the
 * answer starts, except when a call failed or waits for approval, or after the reader's own choice.
 */
export const ToolCalls: FC<PropsWithChildren<{ indices: readonly number[]; count: number }>> = ({ indices, count, children }) => {
  const root = useRef<HTMLDivElement>(null);
  const lockScroll = useScrollLock(root, ANIMATION_DURATION);
  const [chosen, setChosen] = useState<boolean | null>(null);
  const phase = useAuiState((s) => {
    const { parts, status } = s.message;
    const states = indices.flatMap((index) => {
      const part = parts[index];
      return part?.type === "tool-call" ? [toolCallState(part)] : [];
    });
    if (states.some((state) => state === "failed" || state === "approval")) return "attention";
    if (status?.type !== "running") return "finished";
    const last = indices[indices.length - 1] ?? -1;
    const answering = parts.some((part, index) => index > last && part.type === "text" && part.text.trim() !== "");
    return answering && !states.includes("running") ? "finished" : "running";
  });
  const wantsOpen = phase !== "finished";
  const wasOpen = useRef(wantsOpen);
  useLayoutEffect(() => {
    if (wasOpen.current === wantsOpen) return;
    wasOpen.current = wantsOpen;
    if (chosen === null) lockScroll();
  }, [wantsOpen, chosen, lockScroll]);
  const label = `${count} ${count === 1 ? m.ai_chat_tool_call() : m.ai_chat_tool_calls()}`;

  return (
    <Collapsible
      ref={root}
      data-slot="tool-group-root"
      open={chosen ?? wantsOpen}
      onOpenChange={(open) => {
        lockScroll();
        setChosen(open);
      }}
      className="aui-tool-group-root mb-2 w-full"
      style={{ "--animation-duration": `${ANIMATION_DURATION}ms` } as CSSProperties}
    >
      <CollapsibleTrigger
        data-slot="tool-group-trigger"
        className="aui-tool-group-trigger group/trigger flex min-h-7 items-center gap-1.5 rounded-md text-app-detail text-app-text-muted transition-colors outline-none hover:text-app-text focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
      >
        <span className="relative inline-block">
          {label}
          {phase === "running" && <span aria-hidden="true" data-slot="tool-group-trigger-shimmer" className="shimmer pointer-events-none absolute inset-0 motion-reduce:hidden">{label}</span>}
        </span>
        <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 transition-transform duration-(--animation-duration) group-data-panel-open/trigger:rotate-180 motion-reduce:transition-none" />
      </CollapsibleTrigger>
      <CollapsibleContent
        data-slot="tool-group-content"
        className="overflow-hidden outline-none data-open:animate-collapsible-down data-closed:animate-collapsible-up data-closed:pointer-events-none data-closed:fill-mode-forwards data-open:duration-(--animation-duration) data-closed:duration-(--animation-duration) motion-reduce:animate-none"
      >
        <div className="mt-1 flex flex-col rounded-2xl bg-app-card-raised px-3.5 py-1">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
};
