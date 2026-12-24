import { useState } from "react";
import type { SessionCleanupRequest } from "@raceiq/shared/racing/sessions/cleanup"
import { useSessionsPageHost } from "./host";
import { SessionDesktopTable } from "./SessionDesktopTable";
import { SessionEventList } from "./SessionEventList";
import { SessionMobileList } from "./SessionMobileList";
import { SessionsImport } from "./SessionsImport";
import { SessionsPager } from "./SessionsPager";
import { SessionToolbar } from "./SessionToolbar";
import { useExpandedSessions } from "./useExpandedSessions";
import { useLapSort } from "./useLapSort";
import { useSessionBrowser } from "./useSessionBrowser";
import { useSessionActions } from "./useSessionActions";
import { useSessionData } from "./useSessionData";
import { useSessionSelection } from "./useSessionSelection";

export function SessionsPage() {
  const { SessionCleanupDialog, useDeleteLap, storedLapsSectorCount, m, useGameId } = useSessionsPageHost();
  const gameId = useGameId();
  const { sessions, allLaps, lapsBySession, trackNames, carNames, names, isLoading, sessionsError, boundaryFailed, changeBoundary, refreshProcessingStatus } = useSessionData();
  const { exporting, runExport, analyseSession, saveSessionNotes } = useSessionActions(sessions, allLaps, gameId);
  useDeleteLap();
  const sectorCount = Math.max(3, storedLapsSectorCount(allLaps));
  const { lapSortKey, lapSortDir, toggleLapSort } = useLapSort();
  const { expandedSessions, setExpandedSessions, toggleExpand } = useExpandedSessions(sessions);
  const { selectedLaps, setSelectedLaps, selectedSessions, setSelectedSessions, toggleRunSelection, toggleSessionSelection, toggleLapSelection, clearSelection, confirmDelete, setConfirmDelete, isDeleting, deleteError, deleteSelected, completedCleanup } = useSessionSelection(allLaps, lapsBySession);
  const [importOpen, setImportOpen] = useState(false);
  const [cleanupRequest, setCleanupRequest] = useState<SessionCleanupRequest | null>(null);
  const { view, openSessionId, tab, toolbarActivity, setTab, setActivity, setView, list, setOpenSessionId, slice, setPage } = useSessionBrowser({ gameId, isLoading, sessions, allLaps, lapsBySession, names, setExpandedSessions });
  const { sortKey, sortDir, toggleSort, search, setSearch, favoriteOnly, showEmpty, setShowEmpty, records, totals, emptyMessage } = list;
  const { itemCount, totalPages, visiblePage, pageItems, pageEvents, filteredCount, highlightFirst } = slice;

  return (
    <div className="h-full flex flex-col p-4 pb-40 gap-3">
      {importOpen && <SessionsImport gameId={gameId} onClose={() => setImportOpen(false)} />}
      <SessionCleanupDialog request={cleanupRequest} onClose={() => setCleanupRequest(null)} onCompleted={completedCleanup} />
      <SessionToolbar
        sessions={sessions}
        allLaps={allLaps}
        totalCount={totals[view]}
        filteredCount={filteredCount}
        view={view}
        setView={setView}
        sortKey={sortKey}
        setSortKey={list.chooseSortKey}
        showEmpty={showEmpty}
        setShowEmpty={setShowEmpty}
        isLoading={isLoading}
        sessionsError={sessionsError}
        tab={tab}
        setTab={setTab}
        favoriteOnly={favoriteOnly}
        activity={toolbarActivity}
        setActivity={setActivity}
        setFavoriteOnly={list.chooseFavoriteOnly}
        search={search}
        setSearch={setSearch}
        setPage={setPage}
        selectedSessions={selectedSessions}
        selectedLaps={selectedLaps}
        clearSelection={clearSelection}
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
      {boundaryFailed && <p role="alert" className="text-app-caption text-status-danger">{m.sessions_event_change_failed()}</p>}
      {view === "events" ? (
        <SessionEventList
          items={pageEvents}
          names={names}
          records={records}
          isLoading={isLoading}
          sessionsError={sessionsError}
          emptyMessage={emptyMessage}
          gameId={gameId}
          highlightFirst={highlightFirst}
          openSessionId={openSessionId}
          setOpenSessionId={setOpenSessionId}
          selectedSessions={selectedSessions}
          toggleRunSelection={toggleRunSelection}
          lapTable={{ sectorCount, lapSortKey, lapSortDir, toggleLapSort, selectedLaps, toggleLapSelection, refreshProcessingStatus }}
          saveSessionNotes={saveSessionNotes}
          analyseSession={analyseSession}
          changeBoundary={changeBoundary}
        />
      ) : <>
      <SessionMobileList
        records={records}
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
        records={records}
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
      </>}
      <SessionsPager itemCount={itemCount} totalPages={totalPages} visiblePage={visiblePage} setPage={setPage} />
    </div>
  );
}
