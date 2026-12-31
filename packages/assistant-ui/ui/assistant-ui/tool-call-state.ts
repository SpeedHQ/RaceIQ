import type { ToolCallMessagePartStatus } from "@assistant-ui/react";

export type ToolCallState = "running" | "done" | "failed" | "cancelled" | "approval";

/** A call that failed counts as complete with an error result, so its status alone does not tell. */
export function toolCallState({ status, isError }: { status?: ToolCallMessagePartStatus; isError?: boolean }): ToolCallState {
  if (status?.type === "running") return "running";
  if (status?.type === "requires-action") return "approval";
  if (status?.type === "incomplete") return status.reason === "cancelled" ? "cancelled" : "failed";
  return isError ? "failed" : "done";
}
