import { useState, type Dispatch, type SetStateAction } from "react";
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
  const [page, setPage] = useState(0);
  const { view, openSessionId, tab, activity, setTab, setActivity, setView, replaceSearch } = useSessionsUrl(gameId, setPage);
  const list = useSessionList({ sessions, allLaps, lapsBySession, names, tab, activity, setPage });
  const { setOpenSessionId } = useSessionPaging({ isLoading, list, sessions, names, view, tab, activity, openSessionId, replaceSearch, setPage, setExpandedSessions });
  const slice = useSessionPageSlice(list, view, page);
  const toolbarActivity = gameId === "ac-evo" ? activity : null;
  return { view, openSessionId, tab, toolbarActivity, setTab, setActivity, setView, list, setOpenSessionId, slice, setPage };
}
