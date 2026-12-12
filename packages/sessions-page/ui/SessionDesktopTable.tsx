import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import { Fragment } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { sessionCarName, sessionRowKey, sessionTrackName, type SessionRow } from "./helpers";
import { SessionRunTableRow } from "./SessionRunRow";
import { NoteCell } from "./NoteCell";
import { MotecBadge } from "./MotecBadge";
import { SessionLapTable } from "./SessionLapTable";
import { SessionResultMeta } from "./SessionResultMeta";
import { SessionCaptureSplitStatus } from "./SessionCaptureSplitStatus";
import type { LapSortKey, SessionSelectionEvent, SortDir, SortKey } from "./types";
import { useSessionsPageHost } from "./host";
import { SessionOpponentRecords } from "./SessionOpponentRecords";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";

export type SessionDesktopTableProps = {
  lapsBySession: Map<number, LapMeta[]>;
  trackNames: Record<string, string>;
  carNames: Record<string, string>;
  isLoading: boolean;
  sessionsError: boolean;
  gameId: GameId | null;
  emptyMessage: string;
  pageItems: SessionRow[];
  sortKey: SortKey;
  sortDir: SortDir;
  toggleSort: (key: SortKey) => void;
  expandedSessions: Set<number>;
  toggleExpand: (id: number) => void;
  refreshProcessingStatus: () => void;
  selectedSessions: Set<number>;
  setSelectedSessions: React.Dispatch<React.SetStateAction<Set<number>>>;
  toggleSessionSelection: (id: number, event: SessionSelectionEvent) => void;
  selectedLaps: Set<number>;
  toggleLapSelection: (id: number) => void;
  setSelectedLaps: React.Dispatch<React.SetStateAction<Set<number>>>;
  sectorCount: number;
  lapSortKey: LapSortKey;
  lapSortDir: SortDir;
  toggleLapSort: (key: LapSortKey) => void;
  saveSessionNotes: (id: number, notes: string) => void;
  analyseSession: (session: SessionMeta) => void;
};

export function SessionDesktopTable({
  lapsBySession,
  trackNames,
  carNames,
  isLoading,
  sessionsError,
  gameId,
  emptyMessage,
  pageItems,
  sortKey,
  sortDir,
  toggleSort,
  expandedSessions,
  toggleExpand,
  refreshProcessingStatus,
  selectedSessions,
  setSelectedSessions,
  toggleSessionSelection,
  selectedLaps,
  toggleLapSelection,
  setSelectedLaps,
  sectorCount,
  lapSortKey,
  lapSortDir,
  toggleLapSort,
  saveSessionNotes,
  analyseSession,
}: SessionDesktopTableProps) {
  const colCount = 9;
  const { m, Button, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, SortableTableHead, FavoriteToggleButton, RaceResultLedger, SessionTypeBadge, formatLapTime, getLocale } = useSessionsPageHost();
  const pageSessions = pageItems.flatMap((row) => row.kind === "session" ? [row.session] : []);
  const pageLapIds = pageItems.flatMap((row) => row.kind === "run" ? [row.lap.id] : (lapsBySession.get(row.session.id) ?? []).map((lap) => lap.id));
  const allSelected = pageItems.length > 0 && pageSessions.every((session) => selectedSessions.has(session.id)) && pageLapIds.every((id) => selectedLaps.has(id));
  const someSelected = pageSessions.some((session) => selectedSessions.has(session.id)) || pageLapIds.some((id) => selectedLaps.has(id));
  return (
    <div className="hidden flex-1 overflow-auto @3xl/workspace:block">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>
              <input
                type="checkbox"
                aria-label={m.tunes_select_all()}
                checked={allSelected}
                ref={(input) => { if (input) input.indeterminate = someSelected && !allSelected; }}
                onChange={(event) => {
                  const select = event.target.checked;
                  setSelectedSessions((previous) => {
                    const next = new Set(previous);
                    for (const session of pageSessions) {
                      if (select) next.add(session.id);
                      else next.delete(session.id);
                    }
                    return next;
                  });
                  setSelectedLaps((previous) => {
                    const next = new Set(previous);
                    for (const id of pageLapIds) {
                      if (select) next.add(id);
                      else next.delete(id);
                    }
                    return next;
                  });
                }}
                className="accent-app-accent w-4 h-4"
              />
            </TableHead>
            {(
              [
                ["date", m.sessions_col_date()],
                ["laps", m.label_laps()],
                ["best", m.sessions_col_best_lap()],
                ["track", m.label_track()],
                ["car", m.label_car()],
                ["result", m.label_result()],
                ["type", m.label_type()],
              ] as const
            ).map(([field, label]) => (
              <SortableTableHead key={field} direction={sortKey === field ? (sortDir === "asc" ? "ascending" : "descending") : undefined} onSort={() => toggleSort(field)}>
                {label}
              </SortableTableHead>
            ))}
            <TableHead>{m.sessions_col_notes()}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {isLoading ? (
            <TableRow className="hover:bg-transparent">
              <TableCell className="text-center text-app-label" colSpan={colCount}>
                <div className="py-6">{m.common_loading()}</div>
              </TableCell>
            </TableRow>
          ) : sessionsError ? null : pageItems.length === 0 ? (
            <TableRow className="hover:bg-transparent">
              <TableCell className="text-center text-app-label" colSpan={colCount}>
                <div className="py-6">{emptyMessage}</div>
              </TableCell>
            </TableRow>
          ) : (
            pageItems.map((row) => {
              if (row.kind === "run") {
                return <SessionRunTableRow key={sessionRowKey(row)} session={row.session} lap={row.lap} names={{ trackNames, carNames }} selected={selectedLaps.has(row.lap.id)} toggleLapSelection={toggleLapSelection} refreshProcessingStatus={refreshProcessingStatus} />;
              }
              const { session } = row;
              const isBlocked = session.processing.state !== "ready";
              const isProcessing = session.processing.state === "queued" || session.processing.state === "processing";
              const isExpanded = expandedSessions.has(session.id) && !isBlocked;
              const sessionLaps = lapsBySession.get(session.id) ?? [];
              const paceLaps = sessionLaps.filter((lap) => lap.isValid && isPaceLap(lap.classification));
              const bestTime = session.bestLapTime || (paceLaps.length > 0 ? Math.min(...paceLaps.map((lap) => lap.lapTime)) : 0);
              return (
                <Fragment key={sessionRowKey(row)}>
                  <TableRow
                    onClick={() => { if (!isBlocked) toggleExpand(session.id); }}
                    aria-disabled={isBlocked || undefined}
                    aria-busy={isProcessing || undefined}
                    data-state={isExpanded ? "selected" : undefined}
                    className={`${isBlocked ? "" : "cursor-pointer"}${isExpanded && sessionLaps.length > 0 ? " border-b-0" : ""}`}
                  >
                    <TableCell className="text-center" onClick={(event) => event.stopPropagation()}>
                      <input type="checkbox" checked={selectedSessions.has(session.id)} onChange={(event) => toggleSessionSelection(session.id, event)} className="accent-app-accent w-4 h-4" />
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-app-label">
                      <div className="flex items-center gap-2">
                        <span>
                          {parseUtcTimestamp(session.createdAt).toLocaleDateString(getLocale())}{" "}
                          <span className="text-app-text/90">{parseUtcTimestamp(session.createdAt).toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" })}</span>
                        </span>
                        {session.source === "motec" && <MotecBadge />}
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
                    </TableCell>
                    <TableCell className="font-mono tabular-nums text-app-label">{session.lapCount ?? 0}</TableCell>
                    <TableCell className="font-mono tabular-nums text-app-label">{bestTime ? formatLapTime(bestTime) : "—"}</TableCell>
                    <TableCell className="text-app-label">{sessionTrackName(session, { trackNames, carNames })}</TableCell>
                    <TableCell className="text-app-label">{sessionCarName(session, { trackNames, carNames })}</TableCell>
                    <TableCell className="text-app-label">
                      <SessionResultMeta session={session} />
                      <SessionCaptureSplitStatus status={session.captureSplit} sessionId={session.id} processing={session.processing} onRefreshProcessing={refreshProcessingStatus} />
                    </TableCell>
                    <TableCell className="text-app-label"><SessionTypeBadge type={session.sessionType} /></TableCell>
                    <TableCell>
                      <NoteCell value={session.notes ?? undefined} onSave={(notes) => saveSessionNotes(session.id, notes)} />
                    </TableCell>
                  </TableRow>
                  {isExpanded && gameId && (
                    <TableRow className={sessionLaps.length > 0 ? "border-b-0 hover:bg-transparent" : "hover:bg-transparent"}>
                      <TableCell colSpan={colCount} className={sessionLaps.length > 0 ? "[&>section]:border-b-0 [&>div]:border-b-0" : undefined}>
                        <RaceResultLedger sessionId={session.id} gameId={gameId} enabled={isExpanded} laps={sessionLaps} />
                      </TableCell>
                    </TableRow>
                  )}
                  {isExpanded && sessionLaps.length > 0 && (
                    <TableRow className="hover:bg-transparent">
                      <TableCell colSpan={colCount} className="p-0 max-w-0">
                        <div className="bg-transparent [&>[data-slot=table-container]]:rounded-none [&>[data-slot=table-container]]:border-0 [&_[data-slot=table-head]]:bg-transparent">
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
                      </TableCell>
                    </TableRow>
                  )}
                  {isExpanded && gameId === "lmu" && <TableRow className="hover:bg-transparent"><TableCell colSpan={colCount} className="p-0 max-w-0"><SessionOpponentRecords session={session} laps={sessionLaps} enabled={isExpanded} /></TableCell></TableRow>}
                </Fragment>
              );
            })
          )}
        </TableBody>
      </Table>
    </div>
  );
}
