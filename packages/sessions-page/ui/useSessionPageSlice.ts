import { useMemo } from "react";
import { PAGE_SIZE, paginateSessions } from "./helpers";
import type { SessionsView } from "./types";
import type { useSessionList } from "./useSessionList";

export function useSessionPageSlice(list: ReturnType<typeof useSessionList>, view: SessionsView, page: number) {
  const { filtered, eventItems, sortKey } = list;
  const filteredSessionCount = useMemo(() => new Set(filtered.map((row) => row.session.id)).size, [filtered]);
  const itemCount = view === "events" ? eventItems.length : filtered.length;
  const totalPages = Math.max(1, Math.ceil(itemCount / PAGE_SIZE));
  const visiblePage = Math.min(page, totalPages - 1);
  const pageItems = useMemo(() => paginateSessions(filtered, visiblePage).items, [filtered, visiblePage]);
  const pageEvents = useMemo(() => paginateSessions(eventItems, visiblePage).items, [eventItems, visiblePage]);

  const filteredCount = view === "events" ? eventItems.length : filteredSessionCount;
  const highlightFirst = visiblePage === 0 && sortKey !== "best" && sortKey !== "track";
  return { itemCount, totalPages, visiblePage, pageItems, pageEvents, filteredCount, highlightFirst };
}
