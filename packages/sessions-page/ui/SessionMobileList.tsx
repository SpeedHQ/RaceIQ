import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { sessionCarName, sessionRowKey, sessionTrackName, type SessionRow } from "./helpers";
import { SessionRunCard } from "./SessionRunRow";
import { MotecBadge } from "./MotecBadge";
import { SessionLapTable } from "./SessionLapTable";
import { SessionResultMeta } from "./SessionResultMeta";
import { SessionCaptureSplitStatus } from "./SessionCaptureSplitStatus";
import { NoteCell } from "./NoteCell";
import type { LapSortKey, SessionSelectionEvent, SortDir } from "./types";
import { useSessionsPageHost } from "./host";
import { SessionOpponentRecords } from "./SessionOpponentRecords";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";


export type SessionMobileListProps = {
  rows: SessionRow[];
  lapsBySession: Map<number, LapMeta[]>;
  trackNames: Record<string, string>;
  carNames: Record<string, string>;
  isLoading: boolean;
  sessionsError: boolean;
  gameId: GameId | null;
  emptyMessage: string;
  selectedSessions: Set<number>;
  expandedSessions: Set<number>;
  toggleExpand: (id: number) => void;
  refreshProcessingStatus: () => void;
  toggleSessionSelection: (id: number, event: SessionSelectionEvent) => void;
  selectedLaps: Set<number>;
  toggleLapSelection: (id: number) => void;
  sectorCount: number;
  lapSortKey: LapSortKey;
  lapSortDir: SortDir;
  toggleLapSort: (key: LapSortKey) => void;
  saveSessionNotes: (id: number, notes: string) => void;
  analyseSession: (session: SessionMeta) => void;
};

export function SessionMobileList({
  rows,
  lapsBySession,
  trackNames,
  carNames,
  isLoading,
  sessionsError,
  gameId,
  emptyMessage,
  expandedSessions,
  toggleExpand,
  refreshProcessingStatus,
  selectedSessions,
  toggleSessionSelection,
  selectedLaps,
  toggleLapSelection,
  sectorCount,
  lapSortKey,
  lapSortDir,
  toggleLapSort,
  saveSessionNotes,
  analyseSession,
}: SessionMobileListProps) {
  const { m, formatLapTime, RaceResultLedger, FavoriteToggleButton, Button, SessionTypeBadge, getLocale } = useSessionsPageHost();
  return (
    <div className="flex flex-1 flex-col gap-2 overflow-auto @3xl/workspace:hidden">
      {isLoading ? (
        <div className="px-3 py-8 text-center text-app-text/90">{m.common_loading()}</div>
      ) : sessionsError ? null : rows.length === 0 ? (
        <div className="px-3 py-8 text-center text-app-text/90">{emptyMessage}</div>
      ) : (
        rows.map((row) => {
          if (row.kind === "run") {
            return <SessionRunCard key={sessionRowKey(row)} session={row.session} lap={row.lap} names={{ trackNames, carNames }} selected={selectedLaps.has(row.lap.id)} toggleLapSelection={toggleLapSelection} refreshProcessingStatus={refreshProcessingStatus} />;
          }
          const { session } = row;
          const isBlocked = session.processing.state !== "ready";
          const isProcessing = session.processing.state === "queued" || session.processing.state === "processing";
          const isExpanded = expandedSessions.has(session.id) && !isBlocked;
          const sessionLaps = lapsBySession.get(session.id) ?? [];
          const paceLaps = sessionLaps.filter((lap) => lap.isValid && isPaceLap(lap.classification));
          const bestTime = session.bestLapTime || (paceLaps.length > 0 ? Math.min(...paceLaps.map((lap) => lap.lapTime)) : 0);
          return (
            <div key={sessionRowKey(row)} aria-busy={isProcessing || undefined} data-processing-state={isBlocked ? session.processing.state : undefined} className={`min-w-0 overflow-hidden rounded-lg border border-app-border bg-app-surface ${isExpanded ? "bg-app-surface-alt/40" : ""}`}>
              {/* oxlint-disable-next-line a11y/useSemanticElements: wraps checkbox and buttons */}
              <div
                role="button"
                tabIndex={isBlocked ? -1 : 0}
                aria-expanded={isExpanded}
                aria-disabled={isBlocked || undefined}
                aria-busy={isProcessing || undefined}
                className="flex items-start gap-3 p-3 cursor-pointer"
                onClick={() => { if (!isBlocked) toggleExpand(session.id); }}
                onKeyDown={(event) => {
                  if (isBlocked || event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggleExpand(session.id);
                  }
                }}
              >
                <input
                  type="checkbox"
                  checked={selectedSessions.has(session.id)}
                  onChange={(event) => toggleSessionSelection(session.id, event)}
                  onClick={(event) => event.stopPropagation()}
                  className="accent-app-accent w-5 h-5 mt-0.5 shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <div className="text-sm font-semibold text-app-text truncate">{sessionTrackName(session, { trackNames, carNames })}</div>
                    <div className="flex items-center gap-2 shrink-0">
                      <div className="text-app-compact text-app-text/90">
                        {parseUtcTimestamp(session.createdAt).toLocaleDateString(getLocale())} {parseUtcTimestamp(session.createdAt).toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" })}
                        {session.source === "motec" && <MotecBadge />}
                      </div>
                      <FavoriteToggleButton target="session" id={session.id} isFavorite={Boolean(session.isFavorite)} />
                      <Button
                        variant="app-primary"
                        size="app-sm"
                        disabled={session.telemetryAvailable === false || isBlocked}
                        title={session.telemetryAvailable === false ? m.sessions_raw_telemetry_removed() : undefined}
                        onClick={(event) => {
                          event.stopPropagation();
                          analyseSession(session);
                        }}
                      >
                        {m.sessions_analyse_session()}
                      </Button>
                    </div>
                  </div>
                  <div className="mt-0.5 flex items-center gap-2 text-xs text-app-text/90">
                    <span className="min-w-0 truncate">{sessionCarName(session, { trackNames, carNames })}</span>
                    <SessionTypeBadge type={session.sessionType} />
                  </div>
                  <div className="mt-2">
                    <SessionResultMeta session={session} />
                    <SessionCaptureSplitStatus status={session.captureSplit} sessionId={session.id} processing={session.processing} onRefreshProcessing={refreshProcessingStatus} />
                  </div>
                  <div className="flex items-center gap-4 mt-2 text-xs">
                    <span className="text-app-text/90">
                      {m.label_laps()} <span className="text-app-text font-mono tabular-nums">{session.lapCount ?? 0}</span>
                    </span>
                    <span className="text-app-text/90">
                      {m.label_best()} <span className="text-app-text font-mono tabular-nums">{bestTime ? formatLapTime(bestTime) : "—"}</span>
                    </span>
                    <span className="ml-auto text-app-text/90">{isExpanded ? "▾" : "▸"}</span>
                  </div>
                  {/* oxlint-disable-next-line a11y/noStaticElementInteractions: containment prevents card toggle */}
                  <div role="presentation" className="mt-2" onClick={(event) => event.stopPropagation()}>
                    <NoteCell value={session.notes ?? undefined} onSave={(notes) => saveSessionNotes(session.id, notes)} />
                  </div>
                </div>
              </div>
              {isExpanded && gameId && (
                <div className={sessionLaps.length > 0 ? "[&>section]:border-b-0 [&>div]:border-b-0" : undefined}>
                  <RaceResultLedger sessionId={session.id} gameId={gameId} enabled={isExpanded} laps={sessionLaps} />
                </div>
              )}
              {isExpanded && sessionLaps.length > 0 && (
                <div className="min-w-0 bg-transparent [&>[data-slot=table-container]]:max-w-full [&>[data-slot=table-container]]:rounded-none [&>[data-slot=table-container]]:border-0 [&_[data-slot=table-head]]:bg-transparent">
                  <SessionLapTable
                    session={session}
                    laps={sessionLaps}
                    sectorCount={sectorCount}
                    lapSortKey={lapSortKey}
                    lapSortDir={lapSortDir}
                    toggleLapSort={toggleLapSort}
                    selectedLaps={selectedLaps}
                    toggleLapSelection={toggleLapSelection}
                    refreshProcessingStatus={refreshProcessingStatus}
                  />
                </div>
              )}
              {isExpanded && gameId === "lmu" && <SessionOpponentRecords session={session} laps={sessionLaps} enabled={isExpanded} />}
            </div>
          );
        })
      )}
    </div>
  );
}
