import { useCallback, useEffect, type Dispatch, type SetStateAction } from "react";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { SessionNames } from "../contracts";
import { filterSessionRows, PAGE_SIZE } from "./helpers";
import type { useSessionList } from "./useSessionList";
import type { useSessionsUrl } from "./useSessionsUrl";

type SessionPagingInput = {
  list: ReturnType<typeof useSessionList>;
  isLoading: boolean;
  sessions: SessionMeta[];
  names: SessionNames;
  url: ReturnType<typeof useSessionsUrl>;
  setExpandedSessions: Dispatch<SetStateAction<Set<number>>>;
};

/** Moves to the page of a recording that a link or an opponent replay points at. A page saved with the history entry wins. */
export function useSessionPaging({ isLoading, list, sessions, names, url, setExpandedSessions }: SessionPagingInput) {
  const { sorted, eventItems } = list;
  const { view, tab, activity, query, favoriteOnly, openSessionId, savedPage, isCurrent, historyState, setPage, updateUrl } = url;
  const returnSessionId = "opponentReplayReturnSessionId" in historyState ? historyState.opponentReplayReturnSessionId : undefined;
  const setOpenSessionId = useCallback(
    (id: number | undefined) => void updateUrl({ open: id }, { page: savedPage ?? 0, replace: true }),
    [updateUrl, savedPage],
  );

  useEffect(() => {
    if (!isCurrent || isLoading || view !== "events" || openSessionId === undefined || savedPage !== undefined) return;
    const index = eventItems.findIndex((item) => item.kind === "event" && item.event.sessions.some((session) => session.id === openSessionId));
    if (index >= 0) setPage(Math.floor(index / PAGE_SIZE));
  }, [isCurrent, isLoading, view, openSessionId, savedPage, eventItems, setPage]);
  useEffect(() => {
    if (!isCurrent || typeof returnSessionId !== "number" || !Number.isSafeInteger(returnSessionId) || returnSessionId <= 0) return;
    const session = sessions.find((item) => item.id === returnSessionId);
    if (!session || session.processing.state !== "ready") return;
    setExpandedSessions((previous) => new Set([...previous, returnSessionId]));
    const returnTab = session.ownership ?? "mine";
    // Each update replaces the history state, so one replay return is handled once.
    if (view === "events") {
      void updateUrl({ tab: returnTab, open: returnSessionId }, { replace: true });
      return;
    }
    const returnItems = filterSessionRows(sorted, query, returnTab, names, favoriteOnly, activity);
    const index = returnItems.findIndex((item) => item.session.id === returnSessionId);
    void updateUrl(tab === returnTab ? {} : { tab: returnTab, open: undefined }, { page: Math.max(0, Math.floor(index / PAGE_SIZE)), replace: true });
  }, [isCurrent, returnSessionId, sessions, sorted, query, tab, view, names, favoriteOnly, activity, updateUrl, setExpandedSessions]);

  return { setOpenSessionId };
}
