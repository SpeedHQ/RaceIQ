import { useCallback, useMemo, useState } from "react";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { buildSessionEvents, trackRecords } from "./events";
import type { SessionNames } from "../contracts";
import { buildEventItems, buildSessionRows, filterSessionRows, isEmptySessionRow, sortSessionRows, type SessionRow } from "./helpers";
import { useSessionsPageHost } from "./host";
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

function sessionsEmptyMessage(m: ReturnType<typeof useSessionsPageHost>["m"], onlyEmptySessions: boolean, favoriteOnly: boolean, tab: SessionsTab): string {
  if (onlyEmptySessions) return m.sessions_only_empty();
  if (favoriteOnly) return m.sessions_none_favorites();
  return tab === "others" ? m.sessions_none_others() : m.sessions_none();
}

function countTabTotals(rows: SessionRow[], events: ReturnType<typeof buildSessionEvents>, tab: SessionsTab, names: SessionNames) {
  const tabRows = rows.filter((row) => (row.session.ownership ?? "mine") === tab);
  return { events: buildEventItems(events, tabRows, "date", names).length, list: new Set(tabRows.map((row) => row.session.id)).size };
}

function isOnlyEmpty(search: string, favoriteOnly: boolean, hiddenRows: number, listedSessions: number): boolean {
  return !search && !favoriteOnly && hiddenRows > 0 && listedSessions === 0;
}

export function useSessionList({ sessions, allLaps, lapsBySession, names, tab, activity, setPage }: SessionListInput) {
  const { m } = useSessionsPageHost();
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [search, setSearch] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [showEmpty, setShowEmpty] = useState(false);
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
  const allRows = useMemo(() => buildSessionRows(sessions, lapsBySession), [sessions, lapsBySession]);
  const rows = useMemo(() => showEmpty ? allRows : allRows.filter((row) => !isEmptySessionRow(row, lapsBySession)), [allRows, showEmpty, lapsBySession]);
  const sorted = useMemo(() => sortSessionRows(rows, sortKey, sortDir, names), [rows, sortKey, sortDir, names]);
  const filtered = useMemo(() => filterSessionRows(sorted, search, tab, names, favoriteOnly, activity), [sorted, search, tab, names, favoriteOnly, activity]);
  const events = useMemo(() => buildSessionEvents(sessions, lapsBySession), [sessions, lapsBySession]);
  const records = useMemo(() => trackRecords(allLaps), [allLaps]);
  const eventItems = useMemo(() => buildEventItems(events, filtered, sortKey, names), [events, filtered, sortKey, names]);
  const totals = useMemo(() => countTabTotals(rows, events, tab, names), [rows, events, tab, names]);
  const emptyMessage = sessionsEmptyMessage(m, isOnlyEmpty(search, favoriteOnly, allRows.length - rows.length, totals.list), favoriteOnly, tab);
  const chooseSortKey = (key: SortKey) => {
    setSortKey(key);
    setSortDir(key === "date" ? "desc" : "asc");
    setPage(0);
  };
  const chooseFavoriteOnly = (value: boolean) => {
    setFavoriteOnly(value);
    setPage(0);
  };
  return { sortKey, sortDir, toggleSort, chooseSortKey, search, setSearch, favoriteOnly, chooseFavoriteOnly, showEmpty, setShowEmpty, sorted, filtered, records, eventItems, totals, emptyMessage };
}
