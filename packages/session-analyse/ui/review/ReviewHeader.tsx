import { ArrowLeft, Sparkles } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { SESSION_CHAT_ID } from "../SessionChat";

export interface ReviewTab {
  value: string;
  label: string;
}

interface ReviewHeaderProps {
  title: string;
  subtitle: string | undefined;
  tabs: ReviewTab[];
  activeTab: string | null;
  onSelectTab: (value: string) => void;
  onBack: (() => void) | undefined;
  chat: { open: boolean; buttonRef: RefObject<HTMLButtonElement | null>; onToggle: () => void } | null;
  /** Controls of the open tab. They take room from the title, so the tabs keep their place. */
  children?: ReactNode;
}

export function ReviewHeader({ title, subtitle, tabs, activeTab, onSelectTab, onBack, chat, children }: ReviewHeaderProps) {
  return (
    <header className="sticky top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-2.5 bg-app-bg px-4 pt-2.5 @4xl/workspace:flex-nowrap @4xl/workspace:px-7">
      {onBack && (
        <Button variant="app-ghost" size="icon" onClick={onBack} aria-label={m.review_back_to_experiment()} title={m.review_back_to_experiment()} className="size-[38px] !rounded-full bg-app-card text-app-text hover:bg-app-card-raised">
          <ArrowLeft aria-hidden="true" />
        </Button>
      )}
      <div className="flex min-w-0 flex-1 flex-col justify-center">
        <h1 title={title} className="truncate text-app-title leading-tight font-semibold tracking-tight text-app-text">{title}</h1>
        {subtitle && <span title={subtitle} className="truncate text-app-detail leading-tight text-app-text-muted">{subtitle}</span>}
      </div>
      {children}
      <nav aria-label={m.review_views()} className="flex w-fit max-w-full min-w-0 overflow-x-auto rounded-full bg-app-card p-[3px]">
        {tabs.map(({ value, label }) => (
          <Button key={value} variant="app-ghost" aria-current={value === activeTab ? "page" : undefined} onClick={() => onSelectTab(value)}
            className={`h-8 !rounded-full px-3 text-app-detail font-medium focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-app-accent ${value === activeTab ? "bg-app-selected text-app-text" : "text-app-text-secondary hover:text-app-text"}`}>
            {label}
          </Button>
        ))}
      </nav>
      {chat && (
        <Button ref={chat.buttonRef} variant="app-ghost" onClick={chat.onToggle} aria-expanded={chat.open} aria-controls={chat.open ? SESSION_CHAT_ID : undefined}
          className="h-[38px] shrink-0 gap-2 !rounded-full border-transparent bg-app-card px-3.5 text-app-detail font-medium text-app-text hover:bg-app-card-raised hover:text-app-text aria-expanded:bg-app-selected">
          <Sparkles aria-hidden="true" />
          {m.ai_chat_title()}
        </Button>
      )}
    </header>
  );
}
