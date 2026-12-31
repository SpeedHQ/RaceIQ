"use client";

import type { ToolCallMessagePartComponent } from "@assistant-ui/react";
import { memo, useEffect, useState } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { toolCallState } from "./tool-call-state";
import { ToolFallbackApproval } from "./tool-fallback-approval";
import { ToolFallbackArgs, ToolFallbackContent, ToolFallbackError, ToolFallbackResult, ToolFallbackRoot, ToolFallbackTrigger } from "./tool-fallback-sections";

const ToolFallbackImpl: ToolCallMessagePartComponent = ({ toolName, argsText, result, status, isError, addResult, resume, interrupt, approval, respondToApproval }) => {
  const state = toolCallState({ status, isError });
  const isCancelled = state === "cancelled";
  const isRequiresAction = state === "approval";
  // Only a call that ran in view moves; saved calls appear as they ended.
  const [live] = useState(state === "running");
  const [open, setOpen] = useState(isRequiresAction);
  useEffect(() => {
    if (isRequiresAction) setOpen(true);
  }, [isRequiresAction]);
  return (
    <ToolFallbackRoot open={open} onOpenChange={setOpen} className={cn(live && "motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2 motion-safe:duration-[220ms]")}>
      <ToolFallbackTrigger toolName={toolName} state={state} live={live} />
      <ToolFallbackContent>
        <ToolFallbackError status={status} />
        <ToolFallbackArgs argsText={argsText} className={cn(isCancelled && "opacity-60")} />
        {isRequiresAction && <ToolFallbackApproval addResult={addResult} resume={resume} interrupt={interrupt} approval={approval} respondToApproval={respondToApproval} />}
        {!isCancelled && <ToolFallbackResult result={result} />}
      </ToolFallbackContent>
    </ToolFallbackRoot>
  );
};

export const ToolFallback = memo(ToolFallbackImpl) as ToolCallMessagePartComponent & { displayName?: string };
ToolFallback.displayName = "ToolFallback";
