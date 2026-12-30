import { m } from "@raceiq/client-platform/messages";
import { Link } from "@tanstack/react-router";
import type { ChatKind } from "../../contracts";
import { EMPTY_CHAT_CONTENT } from "../assistant-ui/empty-chat-content";
import { ChatCard } from "./chat-card";

/** Takes the place of the message box until an AI provider is set up. */
export function ChatSetupNote() {
  return (
    <div role="status" className="flex min-h-13 shrink-0 items-center justify-between gap-3 rounded-3xl bg-app-card-raised py-1.5 ps-[18px] pe-1.5 text-app-subtext text-app-text-secondary">
      <p>{m.ai_chat_add_provider_key()}</p>
      <Link
        to="/settings/$section"
        params={{ section: "ai" }}
        className="inline-flex h-10 shrink-0 items-center rounded-full bg-app-text px-[18px] font-semibold text-app-card transition-colors hover:bg-app-text-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-app-accent pointer-coarse:h-11"
      >
        {m.ai_chat_setup_ai()}
      </Link>
    </div>
  );
}

export function ChatSetup({ kind, className }: { kind: ChatKind; className?: string }) {
  const { title, prompts } = EMPTY_CHAT_CONTENT[kind];
  return (
    <ChatCard className={className}>
      <div className="my-auto flex flex-col gap-3 py-4">
        <h3 className="text-[1.3125rem] leading-tight font-semibold tracking-tight text-balance text-app-text">{m[title]()}</h3>
        <ul className="flex flex-col gap-2.5">
          {prompts.slice(0, 3).map((key) => <li key={key}>{m[key]()}</li>)}
        </ul>
      </div>
      <ChatSetupNote />
    </ChatCard>
  );
}
