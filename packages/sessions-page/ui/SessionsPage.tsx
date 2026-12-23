import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SessionCleanupRequest, SessionCleanupResult } from "@raceiq/shared/racing/sessions/cleanup"
import { useSessionsPageHost } from "./host";
import { buildSessionRows, filterSessionRows, groupLapsBySession, PAGE_SIZE, paginateSessions, selectionIncludesMotec, sortSessionRows } from "./helpers";
import { SessionDesktopTable } from "./SessionDesktopTable";
import { SessionMobileList } from "./SessionMobileList";
import { SessionImportModal } from "./SessionImportModal";
import { SessionToolbar } from "./SessionToolbar";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { LapSortKey, SessionSelectionEvent, SessionsActivity, SessionsTab, SortDir, SortKey } from "./types";

export function SessionsPage() {
  const { SessionCleanupDialog, Button, useDeleteLap, useLaps, queryKeys, useSessions, invalidateDashboardQueries, useResolveNames, deleteSessions, deleteLaps, patchSessionNotes, exportLapsZip, storedLapsSectorCount, routePrefixForGameId, m, useGameId } = useSessionsPageHost();
  const gameId = useGameId();
  const navigate = useNavigate();
  const location = useLocation();
  const returnSessionId = "opponentReplayReturnSessionId" in location.state ? location.state.opponentReplayReturnSessionId : undefined;
  const restoredReturnSessionRef = useRef<number | null>(null);
  const { data: sessions = [], isLoading, isError: sessionsError } = useSessions();
  const { data: allLaps = [] } = useLaps();
  const queryClient = useQueryClient();
  const refreshProcessingStatus = useCallback(() => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions }),
      queryClient.invalidateQueries({ queryKey: queryKeys.laps }),
    ]);
  }, [queryClient, queryKeys]);
  useDeleteLap();
  const sectorCount = Math.max(3, storedLapsSectorCount(allLaps));
  const [page, setPage] = useState(0);
  const [sortKey, setSortKey] = useState<SortKey>("date");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [lapSortKey, setLapSortKey] = useState<LapSortKey>("lap");
  const [lapSortDir, setLapSortDir] = useState<SortDir>("asc");
  const trackIds = useMemo(() => [...new Set(sessions.map((session) => session.trackId).filter((id): id is string => id != null))].sort(), [sessions]);
  const carIds = useMemo(() => [...new Set(sessions.map((session) => session.carId).filter((id): id is string => id != null))].sort(), [sessions]);
  const { data: resolvedNames } = useResolveNames(trackIds, carIds);
  const trackNames = resolvedNames?.trackNames ?? {};
  const lapsBySession = useMemo(() => groupLapsBySession(allLaps), [allLaps]);
  const carNames = resolvedNames?.carNames ?? {};
  const [expandedSessions, setExpandedSessions] = useState<Set<number>>(new Set());
  useEffect(() => {
    const blockedSessionIds = new Set(sessions.filter((session) => session.processing.state !== "ready").map((session) => session.id));
    if (blockedSessionIds.size === 0) return;
    setExpandedSessions((previous) => {
      if (![...previous].some((id) => blockedSessionIds.has(id))) return previous;
      const next = new Set(previous);
      for (const id of blockedSessionIds) next.delete(id);
      return next;
    });
  }, [sessions]);
  const [selectedLaps, setSelectedLaps] = useState<Set<number>>(new Set());
  const [selectedSessions, setSelectedSessions] = useState<Set<number>>(new Set());
  const [search, setSearch] = useState("");
  const [favoriteOnly, setFavoriteOnly] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [cleanupRequest, setCleanupRequest] = useState<SessionCleanupRequest | null>(null);
  const routeSearch = useSearch({ strict: false }) as { tab?: string; activity?: string };
  const tab: SessionsTab = routeSearch.tab === "others" ? "others" : "mine";
  // Only AC EVO has free-roam runs; other games list circuit sessions only.
  const activity: SessionsActivity = gameId === "ac-evo" && (routeSearch.activity === "circuits" || routeSearch.activity === "time-attack" || routeSearch.activity === "sprint-race")
    ? routeSearch.activity
    : "all";
  const setTab = useCallback(
    (nextTab: SessionsTab) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      navigate({ to: ".", search: (previous: any) => ({ ...previous, tab: nextTab === "mine" ? undefined : nextTab }) } as any);
      setPage(0);
    },
    [navigate],
  );
  const setActivity = useCallback(
    (nextActivity: SessionsActivity) => {
      // The sessions route validates its search; this updater only sets the activity key.
      navigate({ to: ".", search: ((previous: Record<string, unknown>) => ({ ...previous, activity: nextActivity === "all" ? undefined : nextActivity })) as never });
      setPage(0);
    },
    [navigate],
  );

  const runExport = useCallback(
    async (selection: { lapIds?: number[]; sessionIds?: number[] }) => {
      if (selectionIncludesMotec(selection, sessions, allLaps) && !window.confirm(m.sessions_export_motec_whole_session_confirm())) {
        return;
      }
      setExporting(true);
      try {
        await exportLapsZip(selection);
      } catch (error) {
        window.alert(error instanceof Error ? error.message : String(error));
      } finally {
        setExporting(false);
      }
    },
    [allLaps, sessions],
  );
  const analyseSession = useCallback(
    (session: SessionMeta) => {
      if (session.processing.state !== "ready" || !gameId) return;
      const routePrefix = routePrefixForGameId(gameId);
      if (!routePrefix) return;
      void navigate({ to: `/${routePrefix}/sessions/${session.id}/analyse/debrief` as never });
    },
    [gameId, navigate],
  );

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
  const toggleLapSort = useCallback(
    (key: LapSortKey) => {
      if (lapSortKey === key) setLapSortDir((direction) => (direction === "asc" ? "desc" : "asc"));
      else {
        setLapSortKey(key);
        setLapSortDir("asc");
      }
    },
    [lapSortKey],
  );

  const rows = useMemo(() => buildSessionRows(sessions, lapsBySession), [sessions, lapsBySession]);
  const sorted = useMemo(() => sortSessionRows(rows, sortKey, sortDir, { trackNames, carNames }), [rows, sortKey, sortDir, trackNames, carNames]);
  const filtered = useMemo(() => filterSessionRows(sorted, search, tab, { trackNames, carNames }, favoriteOnly, activity), [sorted, search, tab, trackNames, carNames, favoriteOnly, activity]);
  const filteredSessionCount = useMemo(() => new Set(filtered.map((row) => row.session.id)).size, [filtered]);
  const { items: pageItems, totalPages } = useMemo(() => paginateSessions(filtered, page), [filtered, page]);
  useEffect(() => {
    setPage(0);
  }, [sessions.length, search, favoriteOnly]);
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
    if (tab !== returnTab) {
      void navigate({ to: ".", search: ((previous: Record<string, unknown>) => ({ ...previous, tab: returnTab })) as never, replace: true, resetScroll: false });
    }
    const returnItems = filterSessionRows(sorted, search, returnTab, { trackNames, carNames }, favoriteOnly, activity);
    const index = returnItems.findIndex((item) => item.session.id === returnSessionId);
    if (index >= 0) setPage(Math.floor(index / PAGE_SIZE));
  }, [returnSessionId, sessions, sorted, search, tab, trackNames, carNames, favoriteOnly, activity, navigate]);

  const toggleSessionSelection = useCallback(
    (sessionId: number, event: SessionSelectionEvent) => {
      event.stopPropagation();
      setSelectedSessions((previous) => {
        const next = new Set(previous);
        const adding = !next.has(sessionId);
        if (adding) next.add(sessionId);
        else next.delete(sessionId);
        const sessionLaps = lapsBySession.get(sessionId) ?? [];
        setSelectedLaps((previousLaps) => {
          const nextLaps = new Set(previousLaps);
          for (const lap of sessionLaps) {
            if (adding) nextLaps.add(lap.id);
            else nextLaps.delete(lap.id);
          }
          return nextLaps;
        });
        return next;
      });
    },
    [lapsBySession],
  );
  const toggleExpand = useCallback(
    (sessionId: number) => {
      if (sessions.find((session) => session.id === sessionId)?.processing.state !== "ready") return;
      setExpandedSessions((previous) => {
        const next = new Set(previous);
        if (next.has(sessionId)) next.delete(sessionId);
        else next.add(sessionId);
        return next;
      });
    },
    [sessions],
  );
  const toggleLapSelection = useCallback(
    (lapId: number) =>
      setSelectedLaps((previous) => {
        const next = new Set(previous);
        if (next.has(lapId)) next.delete(lapId);
        else next.add(lapId);
        return next;
      }),
    [],
  );
  const deleteSelected = useCallback(async () => {
    setIsDeleting(true);
    setDeleteError(null);
    try {
      if (selectedSessions.size > 0) {
        const response = await deleteSessions([...selectedSessions]);
        if (!response.ok) throw new Error("Failed to delete selected sessions");
      }
      if (selectedLaps.size > 0) {
        const response = await deleteLaps([...selectedLaps]);
        if (!response.ok) throw new Error("Failed to delete selected laps");
      }
      setSelectedLaps(new Set());
      setSelectedSessions(new Set());
      setConfirmDelete(false);
      await Promise.all([queryClient.invalidateQueries({ queryKey: queryKeys.sessions }), queryClient.invalidateQueries({ queryKey: queryKeys.laps }), queryClient.invalidateQueries({ queryKey: queryKeys.userTunes })]);
      invalidateDashboardQueries();
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsDeleting(false);
    }
  }, [selectedLaps, selectedSessions, queryClient]);
  const completedCleanup = useCallback(
    (result: SessionCleanupResult) => {
      setSelectedSessions((previous) => {
        const next = new Set(previous);
        for (const id of result.cleanedSessionIds) next.delete(id);
        return next;
      });
      setSelectedLaps((previous) => {
        const next = new Set(previous);
        for (const lap of allLaps) if (result.cleanedSessionIds.includes(lap.sessionId)) next.delete(lap.id);
        return next;
      });
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.sessions }),
        queryClient.invalidateQueries({ queryKey: queryKeys.laps }),
        queryClient.invalidateQueries({ queryKey: queryKeys.storageSessions }),
        queryClient.invalidateQueries({ queryKey: queryKeys.cacheStatus }),
        queryClient.invalidateQueries({ queryKey: queryKeys.userTunes }),
      ]);
      invalidateDashboardQueries();
    },
    [allLaps, queryClient],
  );
  const saveSessionNotes = useCallback(
    (sessionId: number, notes: string) => {
      void patchSessionNotes(sessionId, notes || null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
    },
    [queryClient],
  );
  const emptyMessage = favoriteOnly ? m.sessions_none_favorites() : tab === "others" ? m.sessions_none_others() : m.sessions_none();

  return (
    <div className="h-full flex flex-col p-4 pb-40 gap-3">
      {importOpen && (
        <SessionImportModal
          gameId={gameId}
          onClose={() => setImportOpen(false)}
          onImported={() => {
            void queryClient.invalidateQueries({ queryKey: queryKeys.sessions });
            void queryClient.invalidateQueries({ queryKey: queryKeys.laps });
            void queryClient.invalidateQueries({ queryKey: queryKeys.userTunes });
            invalidateDashboardQueries();
          }}
        />
      )}
      <SessionCleanupDialog request={cleanupRequest} onClose={() => setCleanupRequest(null)} onCompleted={completedCleanup} />
      <SessionToolbar
        sessions={sessions}
        allLaps={allLaps}
        filteredCount={filteredSessionCount}
        isLoading={isLoading}
        sessionsError={sessionsError}
        tab={tab}
        setTab={setTab}
        favoriteOnly={favoriteOnly}
        activity={gameId === "ac-evo" ? activity : null}
        setActivity={setActivity}
        setFavoriteOnly={(value) => {
          setFavoriteOnly(value);
          setPage(0);
        }}
        search={search}
        setSearch={setSearch}
        setPage={setPage}
        selectedSessions={selectedSessions}
        selectedLaps={selectedLaps}
        clearSelection={() => {
          setSelectedLaps(new Set());
          setSelectedSessions(new Set());
          setConfirmDelete(false);
          setDeleteError(null);
        }}
        exporting={exporting}
        runExport={runExport}
        setImportOpen={setImportOpen}
        openCleanup={() => setCleanupRequest({ mode: "selected", sessionIds: [...selectedSessions] })}
        confirmDelete={confirmDelete}
        setConfirmDelete={setConfirmDelete}
        deleteSelected={deleteSelected}
        isDeleting={isDeleting}
        deleteError={deleteError}
      />
      <SessionMobileList
        rows={pageItems}
        lapsBySession={lapsBySession}
        trackNames={trackNames}
        carNames={carNames}
        isLoading={isLoading}
        sessionsError={sessionsError}
        gameId={gameId}
        emptyMessage={emptyMessage}
        selectedSessions={selectedSessions}
        expandedSessions={expandedSessions}
        toggleExpand={toggleExpand}
        refreshProcessingStatus={refreshProcessingStatus}
        analyseSession={analyseSession}
        toggleSessionSelection={toggleSessionSelection}
        selectedLaps={selectedLaps}
        toggleLapSelection={toggleLapSelection}
        sectorCount={sectorCount}
        lapSortKey={lapSortKey}
        lapSortDir={lapSortDir}
        toggleLapSort={toggleLapSort}
        saveSessionNotes={saveSessionNotes}
      />
      <SessionDesktopTable
        lapsBySession={lapsBySession}
        trackNames={trackNames}
        carNames={carNames}
        isLoading={isLoading}
        sessionsError={sessionsError}
        gameId={gameId}
        emptyMessage={emptyMessage}
        pageItems={pageItems}
        sortKey={sortKey}
        sortDir={sortDir}
        toggleSort={toggleSort}
        expandedSessions={expandedSessions}
        toggleExpand={toggleExpand}
        selectedSessions={selectedSessions}
        refreshProcessingStatus={refreshProcessingStatus}
        setSelectedSessions={setSelectedSessions}
        toggleSessionSelection={toggleSessionSelection}
        analyseSession={analyseSession}
        selectedLaps={selectedLaps}
        toggleLapSelection={toggleLapSelection}
        setSelectedLaps={setSelectedLaps}
        sectorCount={sectorCount}
        lapSortKey={lapSortKey}
        lapSortDir={lapSortDir}
        toggleLapSort={toggleLapSort}
        saveSessionNotes={saveSessionNotes}
      />
      {totalPages > 1 && (
        <div className="flex items-center justify-between text-xs text-app-text/90">
          <span>
            {m.sessions_showing_prefix()} {page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, filtered.length)} {m.sessions_showing_of()} {filtered.length}
          </span>
          <div className="flex gap-1">
            <Button
              variant="app-outline"
              size="app-sm"
              onClick={() => setPage((current) => Math.max(0, current - 1))}
              disabled={page === 0}
              className="!py-1 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              {m.sessions_prev()}
            </Button>
            <Button
              variant="app-outline"
              size="app-sm"
              onClick={() => setPage((current) => Math.min(totalPages - 1, current + 1))}
              disabled={page >= totalPages - 1}
              className="!py-1 disabled:opacity-30 disabled:cursor-not-allowed"
            >
              {m.common_next()}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
