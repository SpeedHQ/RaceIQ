import { useLocation } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import type { SessionsSearch } from "../contracts/search";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { SessionNames } from "../contracts";
import { filterSessionRows, PAGE_SIZE } from "./helpers";
import type { useSessionList } from "./useSessionList";
import type { SessionsActivity, SessionsTab, SessionsView } from "./types";

type SessionPagingInput = {
  list: ReturnType<typeof useSessionList>;
  isLoading: boolean;
  sessions: SessionMeta[];
  names: SessionNames;
  view: SessionsView;
  tab: SessionsTab;
  activity: SessionsActivity;
  openSessionId: number | undefined;
  replaceSearch: (next: Partial<SessionsSearch>) => void;
  setPage: (page: number) => void;
  setExpandedSessions: Dispatch<SetStateAction<Set<number>>>;
};

/** Owns every effect that moves the page; the reset effect must stay ahead of the two that locate a session. */
export function useSessionPaging({ isLoading, list, sessions, names, view, tab, activity, openSessionId, replaceSearch, setPage, setExpandedSessions }: SessionPagingInput) {
  const { search, favoriteOnly, showEmpty, sorted, eventItems } = list;
  const location = useLocation();
  const returnSessionId = "opponentReplayReturnSessionId" in location.state ? location.state.opponentReplayReturnSessionId : undefined;
  const restoredReturnSessionRef = useRef<number | null>(null);
  const locatedOpenRef = useRef<number | undefined>(undefined);
  const setOpenSessionId = useCallback(
    (id: number | undefined) => {
      locatedOpenRef.current = id;
      replaceSearch({ open: id });
    },
    [replaceSearch],
  );

  useEffect(() => {
    setPage(0);
  }, [search, favoriteOnly, showEmpty, setPage]);
  useEffect(() => {
    if (isLoading || view !== "events" || openSessionId === undefined || locatedOpenRef.current === openSessionId) return;
    const index = eventItems.findIndex((item) => item.kind === "event" && item.event.sessions.some((session) => session.id === openSessionId));
    if (index < 0) return;
    locatedOpenRef.current = openSessionId;
    setPage(Math.floor(index / PAGE_SIZE));
  }, [isLoading, view, openSessionId, eventItems, setPage]);
  useEffect(() => {
    if (typeof returnSessionId !== "number" || !Number.isSafeInteger(returnSessionId) || returnSessionId <= 0) {
      restoredReturnSessionRef.current = null;
      return;
    }
    if (restoredReturnSessionRef.current === returnSessionId) return;
    const session = sessions.find((item) => item.id === returnSessionId);
    if (!session || session.processing.state !== "ready") return;
    restoredReturnSessionRef.current = returnSessionId;
    setExpandedSessions((previous) => new Set([...previous, returnSessionId]));
    const returnTab = session.ownership ?? "mine";
    if (view === "events" || tab !== returnTab) replaceSearch({ tab: returnTab, open: view === "events" ? returnSessionId : undefined });
    if (view === "events") return;
    const returnItems = filterSessionRows(sorted, search, returnTab, names, favoriteOnly, activity);
    const index = returnItems.findIndex((item) => item.session.id === returnSessionId);
    if (index >= 0) setPage(Math.floor(index / PAGE_SIZE));
  }, [returnSessionId, sessions, sorted, search, tab, view, names, favoriteOnly, activity, replaceSearch, setPage, setExpandedSessions]);

  return { setOpenSessionId };
}
