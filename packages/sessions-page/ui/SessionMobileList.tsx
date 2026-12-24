import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { fastestPaceLap } from "./events";
import { sessionCarName, sessionRowKey, sessionTrackName, type SessionRow } from "./helpers";
import { SessionRunCard } from "./SessionRunRow";
import { MotecBadge } from "./MotecBadge";
import { LapPaceBars } from "./LapPaceBars";
import { SessionLapPanel } from "./SessionLapPanel";
import { RecordGap } from "./RecordGap";
import { SessionResultMeta } from "./SessionResultMeta";
import { SessionCaptureSplitStatus } from "./SessionCaptureSplitStatus";
import { NoteCell } from "./NoteCell";
import type { LapSortKey, SessionSelectionEvent, SortDir } from "./types";
import { useSessionsPageHost } from "./host";
import type { ReactNode } from "react";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";


export type SessionMobileListProps = {
  rows: SessionRow[];
  lapsBySession: Map<number, LapMeta[]>;
  records: ReadonlyMap<string, number>;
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

export function SessionMobileList(props: SessionMobileListProps) {
  const { rows, trackNames, carNames, isLoading, sessionsError, emptyMessage, selectedLaps, toggleLapSelection, refreshProcessingStatus, ...rest } = props;
  const cardProps = { ...rest, trackNames, carNames, selectedLaps, toggleLapSelection, refreshProcessingStatus };
  const { m } = useSessionsPageHost();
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
          return <SessionMobileCard key={sessionRowKey(row)} {...cardProps} session={row.session} />;
        })
      )}
    </div>
  );
}

type SessionMobileCardProps = Omit<SessionMobileListProps, "rows" | "isLoading" | "sessionsError" | "emptyMessage"> & { session: SessionMeta };

function sessionCardState(session: SessionMeta, expandedSessions: Set<number>, lapsBySession: Map<number, LapMeta[]>) {
  const isBlocked = session.processing.state !== "ready";
  const isExpanded = expandedSessions.has(session.id) && !isBlocked;
  return {
    isBlocked,
    isExpanded,
    sessionLaps: lapsBySession.get(session.id) ?? [],
    isProcessing: session.processing.state === "queued" || session.processing.state === "processing",
    blockedState: isBlocked ? session.processing.state : undefined,
    surface: isExpanded ? "bg-app-surface-alt/40" : "",
  };
}

function SessionMobileCard(props: SessionMobileCardProps) {
  const { session, lapsBySession, gameId, expandedSessions, toggleExpand, refreshProcessingStatus, selectedSessions, toggleSessionSelection, selectedLaps, toggleLapSelection, sectorCount, lapSortKey, lapSortDir, toggleLapSort, saveSessionNotes, analyseSession, records, trackNames, carNames } = props;
  const { isBlocked, isProcessing, isExpanded, blockedState, surface, sessionLaps } = sessionCardState(session, expandedSessions, lapsBySession);
  return (
    <div aria-busy={isProcessing || undefined} data-processing-state={blockedState} className={`min-w-0 overflow-hidden rounded-lg border border-app-border bg-app-surface ${surface}`}>
      <SessionMobileToggle sessionId={session.id} isBlocked={isBlocked} isExpanded={isExpanded} isProcessing={isProcessing} toggleExpand={toggleExpand}>
        <input
          type="checkbox"
          checked={selectedSessions.has(session.id)}
          onChange={(event) => toggleSessionSelection(session.id, event)}
          onClick={(event) => event.stopPropagation()}
          className="accent-app-accent w-5 h-5 mt-0.5 shrink-0"
        />
        <SessionMobileSummary session={session} sessionLaps={sessionLaps} isBlocked={isBlocked} isExpanded={isExpanded} records={records} trackNames={trackNames} carNames={carNames} refreshProcessingStatus={refreshProcessingStatus} saveSessionNotes={saveSessionNotes} analyseSession={analyseSession} />
      </SessionMobileToggle>
      {isExpanded && <SessionLapPanel sessions={[session]} bestLapTime={session.bestLapTime} laps={sessionLaps} gameId={gameId} controls={{ sectorCount, lapSortKey, lapSortDir, toggleLapSort, selectedLaps, toggleLapSelection, refreshProcessingStatus }} />}
    </div>
  );
}

type SessionMobileSummaryProps = Pick<SessionMobileCardProps, "session" | "records" | "trackNames" | "carNames" | "refreshProcessingStatus" | "saveSessionNotes" | "analyseSession"> & { sessionLaps: LapMeta[]; isBlocked: boolean; isExpanded: boolean };

function SessionMobileSummary({ session, sessionLaps, isBlocked, isExpanded, records, trackNames, carNames, refreshProcessingStatus, saveSessionNotes, analyseSession }: SessionMobileSummaryProps) {
  const { m, FavoriteToggleButton, Button, SessionTypeBadge, getLocale } = useSessionsPageHost();
  const bestTime = session.bestLapTime || fastestPaceLap(sessionLaps)?.lapTime || null;
  return (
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
      <LapPaceBars laps={sessionLaps} best={bestTime} className="mt-2 h-6" />
      <SessionMobileStats session={session} bestTime={bestTime} isExpanded={isExpanded} records={records} />
      {/* oxlint-disable-next-line a11y/noStaticElementInteractions: containment prevents card toggle */}
      <div role="presentation" className="mt-2" onClick={(event) => event.stopPropagation()}>
        <NoteCell value={session.notes ?? undefined} onSave={(notes) => saveSessionNotes(session.id, notes)} />
      </div>
    </div>
  );
}

function SessionMobileToggle({ sessionId, isBlocked, isExpanded, isProcessing, toggleExpand, children }: { sessionId: number; isBlocked: boolean; isExpanded: boolean; isProcessing: boolean; toggleExpand: (id: number) => void; children: ReactNode }) {
  return (
    // oxlint-disable-next-line a11y/useSemanticElements: wraps checkbox and buttons
    <div
      role="button"
      tabIndex={isBlocked ? -1 : 0}
      aria-expanded={isExpanded}
      aria-disabled={isBlocked || undefined}
      aria-busy={isProcessing || undefined}
      className="flex items-start gap-3 p-3 cursor-pointer"
      onClick={() => { if (!isBlocked) toggleExpand(sessionId); }}
      onKeyDown={(event) => {
        if (isBlocked || event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          toggleExpand(sessionId);
        }
      }}
    >
      {children}
    </div>
  );
}

function SessionMobileStats({ session, bestTime, isExpanded, records }: Pick<SessionMobileCardProps, "session" | "records"> & { bestTime: number | null; isExpanded: boolean }) {
  const { m, formatLapTime } = useSessionsPageHost();
  return (
    <div className="flex items-center gap-4 mt-2 text-xs">
      <span className="text-app-text/90">
        {m.label_laps()} <span className="text-app-text font-mono tabular-nums">{session.lapCount ?? 0}</span>
      </span>
      <span className="text-app-text/90">
        {m.label_best()} <span className="text-app-text font-mono tabular-nums">{bestTime ? formatLapTime(bestTime) : "—"}</span>
        <RecordGap best={bestTime} record={session.trackId ? records.get(session.trackId) : undefined} />
      </span>
      <span className="ml-auto text-app-text/90">{isExpanded ? "▾" : "▸"}</span>
    </div>
  );
}
