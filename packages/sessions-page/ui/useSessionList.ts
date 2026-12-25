import { useCallback, useMemo, useState } from "react";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { buildSessionEvents, trackRecords } from "./events";
import type { SessionNames } from "../contracts";
import { buildEventItems, buildSessionRows, filterSessionRows, isEmptySessionRow, sortSessionRows } from "./helpers";
import { useSessionsPageHost } from "./host";
import type { SessionsEmptyState } from "./SessionsEmpty";
import type { SessionsActivity, SessionsTab, SortDir, SortKey } from "./types";

type SessionListInput = {
  sessions: SessionMeta[];
  allLaps: LapMeta[];
  lapsBySession: Map<number, LapMeta[]>;
  names: SessionNames;
  tab: SessionsTab;
  activity: SessionsActivity;
  setPage: (page: number) => void;
};

function sessionsEmptyMessage(m: ReturnType<typeof useSessionsPageHost>["m"], onlyEmptySessions: boolean, tab: SessionsTab): string {
  if (onlyEmptySessions) return m.sessions_only_empty();
  return tab === "others" ? m.sessions_none_others() : m.sessions_none();
}

function useSessionSort() {
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const toggleSort = useCallback(
    (key: SortKey) => {
      if (sortKey === key) setSortDir((direction) => (direction === "asc" ? "desc" : "asc"));
      else {
        setSortKey(key);
        setSortDir(key === "best" ? "asc" : "desc");
      }
    },
    [sortKey],
  );
  return { sortKey, sortDir, toggleSort };
}

function useSessionFilters(setPage: (page: number) => void) {
  const [search, setSearch] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [showEmpty, setShowEmpty] = useState(false);
  const chooseFavoriteOnly = (value: boolean) => {
    setFavoriteOnly(value);
    setPage(0);
  };
  const clearFilters = () => {
    setSearch("");
    chooseFavoriteOnly(false);
  };
  const isFiltered = search.trim() !== "" || favoriteOnly;
  return { search, setSearch, favoriteOnly, chooseFavoriteOnly, showEmpty, setShowEmpty, clearFilters: isFiltered ? clearFilters : null };
}

export function useSessionList({ sessions, allLaps, lapsBySession, names, tab, activity, setPage }: SessionListInput) {
  const { m } = useSessionsPageHost();
  const { sortKey, sortDir, toggleSort } = useSessionSort();
  const { search, setSearch, favoriteOnly, chooseFavoriteOnly, showEmpty, setShowEmpty, clearFilters } = useSessionFilters(setPage);
  const allRows = useMemo(() => buildSessionRows(sessions, lapsBySession), [sessions, lapsBySession]);
  const rows = useMemo(() => showEmpty ? allRows : allRows.filter((row) => !isEmptySessionRow(row, lapsBySession)), [allRows, showEmpty, lapsBySession]);
  const sorted = useMemo(() => sortSessionRows(rows, sortKey, sortDir, names), [rows, sortKey, sortDir, names]);
  const filtered = useMemo(() => filterSessionRows(sorted, search, tab, names, favoriteOnly, activity), [sorted, search, tab, names, favoriteOnly, activity]);
  const events = useMemo(() => buildSessionEvents(sessions, lapsBySession), [sessions, lapsBySession]);
  const records = useMemo(() => trackRecords(allLaps), [allLaps]);
  const eventItems = useMemo(() => buildEventItems(events, filtered), [events, filtered]);
  const listedSessions = useMemo(() => rows.filter((row) => (row.session.ownership ?? "mine") === tab).length, [rows, tab]);
  const empty: SessionsEmptyState = {
    message: sessionsEmptyMessage(m, allRows.length > rows.length && listedSessions === 0, tab),
    clearFilters,
  };
  return { sortKey, sortDir, toggleSort, search, setSearch, favoriteOnly, chooseFavoriteOnly, showEmpty, setShowEmpty, sorted, filtered, records, eventItems, empty };
}
