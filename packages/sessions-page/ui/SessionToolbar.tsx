import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { useId } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useSessionsPageHost } from "./host";
import type { SessionsActivity, SessionsTab, SessionsView, SortKey } from "./types";
type RunExport = (selection: { lapIds?: number[]; sessionIds?: number[] }) => void;

export type SessionToolbarProps = {
  sessions: SessionMeta[];
  allLaps: LapMeta[];
  /** Events in the Events view, recordings in the List view. */
  totalCount: number;
  filteredCount: number;
  view: SessionsView;
  setView: (view: SessionsView) => void;
  sortKey: SortKey;
  setSortKey: (key: SortKey) => void;
  showEmpty: boolean;
  setShowEmpty: (value: boolean) => void;
  isLoading: boolean;
  sessionsError: boolean;
  tab: SessionsTab;
  setTab: (tab: SessionsTab) => void;
  favoriteOnly: boolean;
  setFavoriteOnly: (value: boolean) => void;
  /** The AC EVO activity filter; null hides it for games without free-roam runs. */
  activity: SessionsActivity | null;
  setActivity: (activity: SessionsActivity) => void;
  search: string;
  setSearch: (value: string) => void;
  setPage: (page: number) => void;
  selectedSessions: Set<number>;
  selectedLaps: Set<number>;
  clearSelection: () => void;
  exporting: boolean;
  runExport: RunExport;
  setImportOpen: (open: boolean) => void;
  openCleanup: () => void;
  confirmDelete: boolean;
  setConfirmDelete: (confirm: boolean) => void;
  deleteSelected: () => void;
  isDeleting: boolean;
  deleteError: string | null;
};

export function SessionToolbar({
  sessions,
  allLaps,
  totalCount,
  filteredCount,
  view,
  setView,
  sortKey,
  setSortKey,
  showEmpty,
  setShowEmpty,
  isLoading,
  sessionsError,
  tab,
  setTab,
  favoriteOnly,
  setFavoriteOnly,
  activity,
  setActivity,
  search,
  setSearch,
  setPage,
  selectedSessions,
  selectedLaps,
  clearSelection,
  exporting,
  runExport,
  setImportOpen,
  openCleanup,
  confirmDelete,
  setConfirmDelete,
  deleteSelected,
  isDeleting,
  deleteError,
}: SessionToolbarProps) {
  const { m, Button, AppInput, Toggle, ToggleGroup03, useGameRoute } = useSessionsPageHost();
  const gameRoute = useGameRoute();
  const navigate = useNavigate();
  const captureReadinessExplanationId = useId();
  const selectedTelemetryLaps = allLaps.filter((lap) => selectedLaps.has(lap.id) && lap.telemetryAvailable !== false);
  const exportBlockedByCapture = selectedTelemetryLaps.some((lap) => lap.source !== "motec" && lap.standaloneCaptureReady === false);

  return (
    <div className="flex items-center flex-wrap gap-3">
      <h1 className="text-app-title font-semibold text-app-text/90 shrink-0">
        {m.label_sessions()}
        {!isLoading && !sessionsError && (
          <span className="text-app-subtext text-app-text/90 font-normal ml-2">
            {filteredCount === totalCount ? `${totalCount} ${m.sessions_total()}` : `${filteredCount} ${m.sessions_filtered_count()} ${totalCount}`}
          </span>
        )}
      </h1>
      <ToggleGroup03
        ariaLabel={m.sessions_view_label()}
        value={view}
        onValueChange={(next) => {
          if (next === "events" || next === "list") setView(next);
        }}
        options={[
          { value: "events", label: m.sessions_view_events() },
          { value: "list", label: m.sessions_view_list() },
        ]}
      />
      <ToggleGroup03
        ariaLabel={m.label_sessions()}
        value={tab}
        onValueChange={(nextTab) => {
          if (nextTab === "mine" || nextTab === "others") {
            setTab(nextTab);
            setPage(0);
          }
        }}
        options={[
          { value: "mine", label: m.sessions_tab_mine() },
          { value: "others", label: m.sessions_tab_others() },
        ]}
      />
      {activity !== null && (
        <ToggleGroup03
          ariaLabel={m.sessions_activity_filter()}
          value={activity}
          onValueChange={(next) => {
            if (next === "all" || next === "circuits" || next === "time-attack" || next === "sprint-race") setActivity(next);
          }}
          options={[
            { value: "all", label: m.sessions_activity_all() },
            { value: "circuits", label: m.sessions_activity_circuits() },
            { value: "time-attack", label: m.sessions_activity_time_attack() },
            { value: "sprint-race", label: m.sessions_activity_sprints() },
          ]}
        />
      )}
      <Toggle
        variant="app-outline"
        size="app-md"
        showStar
        pressed={favoriteOnly}
        onPressedChange={(pressed) => {
          setFavoriteOnly(pressed);
          setPage(0);
        }}
      >
        {m.sessions_filter_favorites()}
      </Toggle>
      <Toggle variant="app-outline" size="app-md" pressed={showEmpty} onPressedChange={setShowEmpty}>
        {m.sessions_show_empty()}
      </Toggle>
      {view === "events" && (
        <ToggleGroup03
          ariaLabel={m.sessions_sort_label()}
          value={sortKey === "best" || sortKey === "track" ? sortKey : "date"}
          onValueChange={(next) => {
            if (next === "date" || next === "best" || next === "track") setSortKey(next);
          }}
          options={[
            { value: "date", label: m.sessions_col_date() },
            { value: "best", label: m.sessions_col_best_lap() },
            { value: "track", label: m.label_track() },
          ]}
        />
      )}
      <Button variant="app-outline" size="app-md" onClick={() => setImportOpen(true)}>
        {m.sessions_import()}
      </Button>
      <AppInput
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder={m.sessions_search_placeholder()}
        className="h-8 min-w-[200px] flex-1 px-2.5 py-1 focus-visible:border-app-accent focus-visible:ring-app-accent @3xl/workspace:w-64 @3xl/workspace:flex-none"
      />
      {(selectedLaps.size > 0 || selectedSessions.size > 0) && <div className="fixed inset-x-4 bottom-[max(1rem,env(safe-area-inset-bottom))] z-40 mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-wrap items-center justify-center gap-2 rounded-xl border border-app-border bg-app-bg p-3 shadow-xl">
        <span className="text-app-caption text-app-text-muted" role="status">{selectedLaps.size || selectedSessions.size} {m.trackdetail_selected()}</span>
        <Button variant="app-outline" size="app-md" onClick={clearSelection} disabled={isDeleting}>
          {m.tunes_deselect_all()}
        </Button>
        {selectedTelemetryLaps.length > 0 && (
          <div className="flex flex-col gap-1">
            <Button
              variant="app-primary"
              size="app-md"
              disabled={exporting || exportBlockedByCapture}
              aria-describedby={exportBlockedByCapture ? captureReadinessExplanationId : undefined}
              onClick={() => runExport({ lapIds: selectedTelemetryLaps.map((lap) => lap.id) })}
            >
              {exporting ? m.common_loading() : m.label_export()}
            </Button>
            {exportBlockedByCapture && <span id={captureReadinessExplanationId} className="max-w-64 text-app-label text-app-text/90" role="status">{m.sessions_export_capture_not_ready()}</span>}
          </div>
        )}
        {(() => {
            const ids = [...selectedLaps];
            const lapA = allLaps.find((lap) => lap.id === ids[0]);
            const lapB = allLaps.find((lap) => lap.id === ids[1]);
            const sessionA = sessions.find((session) => session.id === lapA?.sessionId);
            const sessionB = sessions.find((session) => session.id === lapB?.sessionId);
            const canCompare = selectedLaps.size === 2 && lapA && lapB && sessionA && sessionB && lapA.processing.state === "ready" && lapB.processing.state === "ready" && sessionA.processing.state === "ready" && sessionB.processing.state === "ready" && sessionA.trackId === sessionB.trackId && lapA.telemetryAvailable !== false && lapB.telemetryAvailable !== false;
            return (
              <Button
                variant="app-primary"
                size="app-md"
                disabled={!canCompare}
                onClick={() => {
                  if (!canCompare) return;
                  navigate({
                    to: `${gameRoute}/compare` as never,
                    search: { track: sessionA.trackId, carA: sessionA.carId, carB: sessionB.carId, lapA: lapA.id, lapB: lapB.id } as never,
                  });
                }}
              >
                {m.sessions_compare_two()}
              </Button>
            );
          })()}
        {selectedSessions.size > 0 && (
          <Button variant="app-outline" size="app-md" onClick={openCleanup}>
            {m.sessions_cleanup_free_space()}
          </Button>
        )}
        {!confirmDelete ? (
            <Button variant="app-danger" size="app-md" onClick={() => setConfirmDelete(true)}>
              {m.common_delete()} {selectedSessions.size > 0 ? `${selectedSessions.size} ${m.sessions_count_sessions()}` : ""}
              {selectedSessions.size > 0 && selectedLaps.size > 0 ? " + " : ""}
              {selectedLaps.size > 0 ? `${selectedLaps.size} ${m.sessions_count_laps()}` : ""}
            </Button>
          ) : (
            <div className="flex flex-wrap items-center justify-center gap-2">
              <span className="text-app-caption font-medium text-status-danger">{m.trackdetail_confirm()}</span>
              <Button variant="app-danger" size="app-sm" onClick={deleteSelected} disabled={isDeleting}>
                {isDeleting ? m.common_loading() : m.trackdetail_yes()}
              </Button>
              <Button variant="app-outline" size="app-sm" onClick={() => setConfirmDelete(false)} disabled={isDeleting}>
                {m.common_cancel()}
              </Button>
            </div>
          )}
      </div>}
      {deleteError && (
        <p role="alert" className="text-app-caption text-status-danger">
          {deleteError}
        </p>
      )}
      {sessionsError && (
        <p role="alert" className="text-app-caption text-status-danger">
          {m.common_error()}
        </p>
      )}
    </div>
  );
}
