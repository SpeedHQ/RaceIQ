import type { ReactNode } from "react";
import { m } from "@raceiq/client-platform/messages";
import { cn } from "@raceiq/frontend-pure/class-names";

export const CHAT_CARD = "flex min-h-0 min-w-0 flex-col rounded-app-card bg-app-card pt-4 pb-3.5";
export const CHAT_TITLE = "min-w-0 truncate text-[1.0625rem] font-semibold tracking-tight text-app-text";

/** The chat card without a conversation: while it loads, fails, or needs an AI provider. */
export function ChatCard({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn(CHAT_CARD, "h-full px-5", className)}>
      <h2 className={cn(CHAT_TITLE, "flex min-h-9 shrink-0 items-center")}>{m.ai_chat_title()}</h2>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pt-2 text-app-subtext text-app-text-muted">{children}</div>
    </div>
  );
}
