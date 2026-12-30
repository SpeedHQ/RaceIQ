import { useState } from "react";
import type { SessionCleanupRequest } from "@raceiq/shared/racing/sessions/cleanup"
import { SessionCleanupDialog } from "./SessionCleanupDialog";
import { useDeleteLap } from "@raceiq/client-platform/hooks/laps";
import { storedLapsSectorCount } from "@raceiq/client-platform/format/lap-sectors";
import { m } from "@raceiq/client-platform/messages";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { getLocale } from "@raceiq/client-platform/runtime";
import { SessionEventList } from "./SessionEventList";
import { SessionList } from "./SessionList";
import { SessionsImport } from "./SessionsImport";
import { SessionsPager } from "./SessionsPager";
import { PageSelectAll } from "./SelectAll";
import { SessionToolbar } from "./SessionToolbar";
import type { SetupImport, StintTable } from "./types";
import { useExpandedSessions } from "./useExpandedSessions";
import { useLapSort } from "./useLapSort";
import { useSessionBrowser } from "./useSessionBrowser";
import { useSessionActions } from "./useSessionActions";
import { useSessionData } from "./useSessionData";
import { useSessionSelection } from "./useSessionSelection";
import { useSplitLayout } from "./useSplitLayout";

export function SessionsPage({ SetupImport, StintTable }: { SetupImport: SetupImport; StintTable: StintTable }) {
  const gameId = useGameId();
  const { sessions, allLaps, lapsBySession, trackNames, names, isLoading, sessionsError, boundaryFailed, changeBoundary, refreshProcessingStatus } = useSessionData();
  const { exporting, runExport, analyseSession, saveSessionNotes } = useSessionActions(sessions, allLaps, gameId);
  useDeleteLap();
  const sectorCount = Math.max(3, storedLapsSectorCount(allLaps));
  const { lapSortKey, lapSortDir, toggleLapSort } = useLapSort();
  const { expandedSessions, setExpandedSessions, toggleExpand } = useExpandedSessions(sessions);
  const { selectedLaps, setSelectedLaps, selectedSessions, setSelectedSessions, toggleRunSelection, toggleSessionSelection, toggleLapSelection, clearSelection, confirmDelete, setConfirmDelete, isDeleting, deleteError, deleteSelected, completedCleanup } = useSessionSelection(allLaps, lapsBySession);
  const [importOpen, setImportOpen] = useState(false);
  const [cleanupRequest, setCleanupRequest] = useState<SessionCleanupRequest | null>(null);
  const { view, openSessionId, tab, toolbarActivity, favoriteOnly, searchText, setTab, setActivity, setView, setFavoriteOnly, setSearch, list, setOpenSessionId, slice, setPage } = useSessionBrowser({ gameId, isLoading, sessions, allLaps, lapsBySession, names, setExpandedSessions });
  const { sortKey, sortDir, toggleSort, showEmpty, setShowEmpty, records, empty } = list;
  const { itemCount, totalPages, visiblePage, pageItems, pageEvents, filteredCount } = slice;

  const { viewRef, headRef, isSplit, headHeight } = useSplitLayout();

  const lapTable = { sectorCount, lapSortKey, lapSortDir, toggleLapSort, selectedLaps, toggleLapSelection, refreshProcessingStatus };
  const pager = <SessionsPager itemCount={itemCount} totalPages={totalPages} visiblePage={visiblePage} setPage={setPage} />;

  return (
    <div ref={viewRef} className="ses-view" data-locale={getLocale()}>
      {importOpen && <SessionsImport gameId={gameId} SetupImport={SetupImport} onClose={() => setImportOpen(false)} />}
      <SessionCleanupDialog request={cleanupRequest} onClose={() => setCleanupRequest(null)} onCompleted={completedCleanup} />
      <div ref={headRef} className="ses-top">
        <SessionToolbar
          sessions={sessions}
          allLaps={allLaps}
          trackNames={trackNames}
          count={filteredCount}
          view={view}
          setView={setView}
          showEmpty={showEmpty}
          setShowEmpty={setShowEmpty}
          isLoading={isLoading}
          sessionsError={sessionsError}
          tab={tab}
          setTab={setTab}
          favoriteOnly={favoriteOnly}
          activity={toolbarActivity}
          setActivity={setActivity}
          setFavoriteOnly={setFavoriteOnly}
          search={searchText}
          setSearch={setSearch}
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
          selectAll={<PageSelectAll view={view} pageEvents={pageEvents} pageItems={pageItems} isLoading={isLoading} sessionsError={sessionsError} lapsBySession={lapsBySession} selectedSessions={selectedSessions} setSelectedSessions={setSelectedSessions} selectedLaps={selectedLaps} setSelectedLaps={setSelectedLaps} />}
        />
        {boundaryFailed && <p role="alert" className="ses-alert">{m.sessions_event_change_failed()}</p>}
      </div>
      {view === "events" ? (
        <SessionEventList
          items={pageEvents}
          names={names}
          records={records}
          isLoading={isLoading}
          sessionsError={sessionsError}
          empty={empty}
          gameId={gameId}
          StintTable={StintTable}
          isSplit={isSplit}
          headHeight={headHeight}
          pager={pager}
          openSessionId={openSessionId}
          setOpenSessionId={setOpenSessionId}
          selectedSessions={selectedSessions}
          toggleRunSelection={toggleRunSelection}
          lapTable={lapTable}
          saveSessionNotes={saveSessionNotes}
          analyseSession={analyseSession}
          changeBoundary={changeBoundary}
        />
      ) : (
        <>
          <SessionList
            rows={pageItems}
            lapsBySession={lapsBySession}
            records={records}
            names={names}
            isLoading={isLoading}
            sessionsError={sessionsError}
            gameId={gameId}
            empty={empty}
            sortKey={sortKey}
            sortDir={sortDir}
            toggleSort={toggleSort}
            expandedSessions={expandedSessions}
            toggleExpand={toggleExpand}
            selectedSessions={selectedSessions}
            setSelectedSessions={setSelectedSessions}
            toggleSessionSelection={toggleSessionSelection}
            setSelectedLaps={setSelectedLaps}
            lapTable={lapTable}
            saveSessionNotes={saveSessionNotes}
            analyseSession={analyseSession}
          />
          {pager}
        </>
      )}
    </div>
  );
}
