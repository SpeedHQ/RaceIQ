"use client";

import { type ToolCallMessagePartStatus, useScrollLock, useToolCallElapsed } from "@assistant-ui/react";
import { AlertCircleIcon, CheckIcon, ChevronDownIcon, LoaderIcon, XCircleIcon } from "lucide-react";
import type { ComponentType } from "react";
import * as React from "react";
import { m } from "@raceiq/client-platform/messages";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@raceiq/client-ui/collapsible";

import { cn } from "@raceiq/frontend-pure/class-names";
import type { ToolCallState } from "./tool-call-state";

const ANIMATION_DURATION = 200;
type ToolFallbackRootProps = Omit<React.ComponentProps<typeof Collapsible>, "open" | "onOpenChange"> & { open?: boolean; onOpenChange?: (open: boolean) => void; defaultOpen?: boolean };

export function ToolFallbackRoot({ className, open: controlledOpen, onOpenChange: controlledOnOpenChange, defaultOpen = false, children, ...props }: ToolFallbackRootProps) {
  const collapsibleRef = React.useRef<HTMLDivElement>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const lockScroll = useScrollLock(collapsibleRef, ANIMATION_DURATION);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;
  const handleOpenChange = React.useCallback(
    (open: boolean) => {
      lockScroll();
      if (!isControlled) setUncontrolledOpen(open);
      controlledOnOpenChange?.(open);
    },
    [lockScroll, isControlled, controlledOnOpenChange],
  );
  return (
    <Collapsible
      ref={collapsibleRef}
      data-slot="tool-fallback-root"
      open={isOpen}
      onOpenChange={handleOpenChange}
      className={cn("aui-tool-fallback-root group/tool-fallback-root w-full", className)}
      style={{ "--animation-duration": `${ANIMATION_DURATION}ms` } as React.CSSProperties}
      {...props}
    >
      {children}
    </Collapsible>
  );
}

const STATES: Record<ToolCallState, { Icon: ComponentType<{ className?: string }>; className: string; label: () => string; quiet?: boolean }> = {
  running: { Icon: LoaderIcon, className: "motion-safe:animate-spin motion-safe:[animation-duration:0.7s]", label: () => m.driver_status_running(), quiet: true },
  done: { Icon: CheckIcon, className: "text-status-success", label: () => m.ai_chat_used_tool(), quiet: true },
  failed: { Icon: XCircleIcon, className: "text-status-danger", label: () => m.driver_status_failed() },
  cancelled: { Icon: XCircleIcon, className: "text-app-text-muted", label: () => m.ai_chat_cancelled_tool() },
  approval: { Icon: AlertCircleIcon, className: "text-status-warning", label: () => m.ai_chat_tool_needs_approval() },
};
const formatToolDuration = (ms: number) => {
  if (ms < 1000) return "<1s";
  const seconds = ms / 1000;
  if (seconds < 10) return `${(Math.floor(seconds * 10) / 10).toFixed(1)}s`;
  if (seconds < 60) return `${Math.floor(seconds)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.floor(seconds % 60)}s`;
};

export function ToolFallbackTrigger({ toolName, state, live, className, ...props }: React.ComponentProps<typeof CollapsibleTrigger> & { toolName: string; state: ToolCallState; live: boolean }) {
  const { Icon, className: iconClassName, label, quiet } = STATES[state];
  return (
    <CollapsibleTrigger
      data-slot="tool-fallback-trigger"
      data-state={state}
      className={cn(
        "aui-tool-fallback-trigger group/trigger flex min-h-9 w-full items-center gap-2 rounded-md text-start text-app-detail text-app-text-secondary transition-colors outline-none hover:text-app-text focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11",
        className,
      )}
      {...props}
    >
      <Icon key={state} aria-hidden="true" className={cn("size-3.5 shrink-0", iconClassName, live && state === "done" && "motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-50 motion-safe:duration-[240ms]")} />
      <span className={cn("min-w-0 flex-1 truncate font-medium", state === "cancelled" && "text-app-text-muted line-through")}>{toolName}</span>{" "}
      <span className={quiet ? "sr-only" : "shrink-0 text-app-label text-app-text-muted"}>{label()}</span>
      <ToolFallbackDuration />
      <ChevronDownIcon aria-hidden="true" className="size-3.5 shrink-0 text-app-text-muted transition-transform duration-(--animation-duration) group-data-panel-open/trigger:rotate-180 motion-reduce:transition-none" />
    </CollapsibleTrigger>
  );
}

function ToolFallbackDuration({ className, ...props }: React.ComponentProps<"span">) {
  const elapsedMs = useToolCallElapsed();
  if (elapsedMs === undefined) return null;
  return (
    <span data-slot="tool-fallback-duration" className={cn("aui-tool-fallback-duration text-muted-foreground text-app-label tabular-nums", className)} {...props}>
      {formatToolDuration(elapsedMs)}
    </span>
  );
}

export function ToolFallbackContent({ className, children, ...props }: React.ComponentProps<typeof CollapsibleContent>) {
  return (
    <CollapsibleContent
      data-slot="tool-fallback-content"
      className={cn(
        "aui-tool-fallback-content relative overflow-hidden text-app-label outline-none",
        "group/collapsible-content ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:animate-none",
        "data-closed:animate-collapsible-up",
        "data-open:animate-collapsible-down",
        "data-closed:fill-mode-forwards",
        "data-closed:pointer-events-none",
        "data-open:duration-(--animation-duration)",
        "data-closed:duration-(--animation-duration)",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "flex flex-col gap-2 pt-0.5 pb-2.5 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:animate-none",
          "group-data-open/collapsible-content:animate-in group-data-open/collapsible-content:fade-in-0 group-data-open/collapsible-content:blur-in-[2px] group-data-open/collapsible-content:slide-in-from-top-1",
          "group-data-closed/collapsible-content:animate-out group-data-closed/collapsible-content:fade-out-0 group-data-closed/collapsible-content:blur-out-[2px] group-data-closed/collapsible-content:slide-out-to-top-1",
          "group-data-closed/collapsible-content:duration-(--animation-duration) group-data-open/collapsible-content:duration-(--animation-duration)",
        )}
      >
        {children}
      </div>
    </CollapsibleContent>
  );
}

export function ToolFallbackArgs({ argsText, className, ...props }: React.ComponentProps<"div"> & { argsText?: string }) {
  if (!argsText) return null;
  return (
    <div data-slot="tool-fallback-args" className={cn("aui-tool-fallback-args", className)} {...props}>
      <pre className="aui-tool-fallback-args-value bg-app-bg text-app-text-secondary rounded-xl px-3 py-2.5 font-mono text-app-label whitespace-pre-wrap wrap-anywhere">{argsText}</pre>
    </div>
  );
}

export function ToolFallbackResult({ result, className, ...props }: React.ComponentProps<"div"> & { result?: unknown }) {
  if (result === undefined) return null;
  return (
    <div data-slot="tool-fallback-result" className={cn("aui-tool-fallback-result", className)} {...props}>
      <p className="aui-tool-fallback-result-header text-muted-foreground text-app-label font-medium">{m.ai_chat_tool_result()}:</p>
      <pre className="aui-tool-fallback-result-content bg-app-bg text-app-text-secondary mt-1 max-h-64 overflow-y-auto rounded-xl px-3 py-2.5 font-mono text-app-label whitespace-pre-wrap wrap-anywhere">
        {typeof result === "string" ? result : JSON.stringify(result, null, 2)}
      </pre>
    </div>
  );
}

export function ToolFallbackError({ status, className, ...props }: React.ComponentProps<"div"> & { status?: ToolCallMessagePartStatus }) {
  if (status?.type !== "incomplete") return null;
  const error = status.error;
  const errorText = error ? (typeof error === "string" ? error : JSON.stringify(error)) : null;
  if (!errorText) return null;
  const isCancelled = status.reason === "cancelled";
  return (
    <div data-slot="tool-fallback-error" className={cn("aui-tool-fallback-error", className)} {...props}>
      <p className="aui-tool-fallback-error-header text-muted-foreground font-semibold">{isCancelled ? m.ai_chat_cancelled_reason() : m.ai_chat_tool_error()}</p>
      <p className="aui-tool-fallback-error-reason text-muted-foreground wrap-anywhere">{errorText}</p>
    </div>
  );
}
