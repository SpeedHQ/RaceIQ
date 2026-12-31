import { FOCUS, PRESSABLE } from "@/components/logbook/styles";
import { m } from "@raceiq/client-platform/messages";
import type { ChatRow } from "@raceiq/shared/integrations/ai/chat-list";
import { Trash2 } from "lucide-react";
import { useEffect, useRef } from "react";
import { type ChatFilter, chatDetail, chatTitle, groupByDay } from "./chat-rows";
import { LIST_BUTTON, PILL, ROUND_ICON } from "./styles";

interface ChatListProps {
  /** The chats that match the search, newest first. */
  rows: ChatRow[];
  selectedId?: string;
  search: string;
  filter: ChatFilter;
  now?: Date;
  onSearch: (search: string) => void;
  onFilter: (filter: ChatFilter) => void;
  onSelect: (threadId: string) => void;
  onDelete: (row: ChatRow) => void;
}

export const chatRowId = (threadId: string) => `chat-${threadId}`;

function ChatListRow({ row, selected, onSelect, onDelete }: { row: ChatRow; selected: boolean } & Pick<ChatListProps, "onSelect" | "onDelete">) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <li ref={ref} data-testid={`chat-row-${row.threadId}`} className={`group/row relative rounded-[14px] hover:bg-app-card-raised ${selected ? "@min-[768px]/workspace:bg-app-selected" : ""}`}>
      <button
        id={chatRowId(row.threadId)}
        type="button"
        aria-current={selected || undefined}
        onClick={() => onSelect(row.threadId)}
        className={`pointer-coarse:pe-12 ${LIST_BUTTON}`}
      >
        <span className="line-clamp-3 leading-snug font-medium text-app-text wrap-anywhere">{chatTitle(row)}</span>
        <span className="block truncate text-app-detail text-app-text-muted">{chatDetail(row)}</span>
      </button>
      <button
        type="button"
        title={m.chats_delete_title()}
        aria-label={`${m.chats_delete_title()}: ${chatTitle(row)}`}
        onClick={() => onDelete(row)}
        className={`absolute end-1 top-1/2 -translate-y-1/2 bg-app-card-raised opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 pointer-coarse:opacity-100 ${ROUND_ICON}`}
      >
        <Trash2 aria-hidden="true" className="size-4" />
      </button>
    </li>
  );
}

/** Search, type filter and the chats, grouped by the day of their last message. */
export function ChatList({ rows, selectedId, search, filter, now = new Date(), onSearch, onFilter, onSelect, onDelete }: ChatListProps) {
  const filters: [ChatFilter, string][] = [
    ["all", m.browser_all()],
    ["analyse", m.label_laps()],
    ["compare", m.chats_filter_comparisons()],
    ["tune", m.nav_experiments()],
  ];
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col rounded-app-card bg-app-card px-2.5 pt-3 pb-2.5 text-app-subtext text-app-text">
      <input
        type="search"
        value={search}
        placeholder={m.chats_search()}
        aria-label={m.chats_search()}
        onChange={(event) => onSearch(event.target.value)}
        className={`h-10 w-full min-w-0 shrink-0 rounded-full bg-app-bg px-4 [color-scheme:dark] placeholder:text-app-text-muted ${FOCUS}`}
      />
      <div role="group" aria-label={m.label_type()} className="flex shrink-0 flex-wrap gap-x-0.5 pt-2 pb-2.5">
        {filters.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={value === filter}
            onClick={() => onFilter(value)}
            className={`min-h-[34px] rounded-full px-2 text-app-detail font-medium whitespace-nowrap pointer-coarse:min-h-11 ${PRESSABLE} ${value === filter ? "bg-app-selected text-app-text" : "text-app-text-muted hover:text-app-text"}`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="-me-1.5 min-h-0 flex-1 overflow-y-auto pe-1.5 [scrollbar-color:var(--app-border)_transparent] [scrollbar-width:thin]">
        {rows.length === 0 ? (
          <div className="grid justify-items-start gap-3 px-3 py-4 text-app-text-muted">
            <p>{m.chats_no_match()}</p>
            <button
              type="button"
              className={PILL}
              onClick={() => {
                onSearch("");
                onFilter("all");
              }}
            >
              {m.chats_show_all()}
            </button>
          </div>
        ) : groupByDay(rows, now).map((group) => (
          <section key={group.day}>
            <h2 className="px-3 pt-3 pb-1 text-app-detail text-app-text-muted">{group.day}</h2>
            <ul>
              {group.rows.map((row) => <ChatListRow key={row.threadId} row={row} selected={row.threadId === selectedId} onSelect={onSelect} onDelete={onDelete} />)}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}
