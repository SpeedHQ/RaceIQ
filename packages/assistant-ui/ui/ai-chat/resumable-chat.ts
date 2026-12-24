import type { ChatRunStatus } from "./chat-history";

export function resolvedResumableThreadId(threadId: string | undefined, runStatus: ChatRunStatus | undefined, runStatusFetched: boolean): string | undefined {
  if (!threadId || !runStatusFetched || runStatus?.status !== "active" || !runStatus.runId) return undefined;
  return threadId;
}
