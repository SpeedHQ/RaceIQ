import type { Dispatch, SetStateAction } from "react";
import type { SessionNames } from "../contracts";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { useSessionList } from "./useSessionList";
import { useSessionPageSlice } from "./useSessionPageSlice";
import { useSessionPaging } from "./useSessionPaging";
import { useSessionsUrl } from "./useSessionsUrl";

type SessionBrowserInput = {
  gameId: string | null;
  isLoading: boolean;
  sessions: SessionMeta[];
  allLaps: LapMeta[];
  lapsBySession: Map<number, LapMeta[]>;
  names: SessionNames;
  setExpandedSessions: Dispatch<SetStateAction<Set<number>>>;
};

export function useSessionBrowser({ gameId, isLoading, sessions, allLaps, lapsBySession, names, setExpandedSessions }: SessionBrowserInput) {
  const url = useSessionsUrl(gameId);
  const { view, openSessionId, tab, activity, query, favoriteOnly, savedPage, setPage, clearFilters } = url;
  const list = useSessionList({ sessions, allLaps, lapsBySession, names, tab, activity, query, favoriteOnly, clearFilters, setPage });
  const { setOpenSessionId } = useSessionPaging({ isLoading, list, sessions, names, url, setExpandedSessions });
  const slice = useSessionPageSlice(list, view, savedPage ?? 0);
  const toolbarActivity = gameId === "ac-evo" ? activity : null;
  return {
    view, openSessionId, tab, toolbarActivity, favoriteOnly, list, slice, setOpenSessionId, setPage,
    searchText: url.searchText, setSearch: url.setSearch, setFavoriteOnly: url.setFavoriteOnly,
    setTab: url.setTab, setActivity: url.setActivity, setView: url.setView,
  };
}
