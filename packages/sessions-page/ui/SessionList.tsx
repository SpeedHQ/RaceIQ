import { Link } from "@tanstack/react-router";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { AnalyseButton } from "./AnalyseButton";
import { fastestPaceLap } from "./events";
import { formatDay, formatTime } from "./format";
import { sessionCarName, sessionRowKey, sessionTrackName, type SessionRow } from "./helpers";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { SessionTrackOutline } from "./SessionTrackOutline";
import { useGameRoute } from "@raceiq/client-platform/stores/game";
import { FavoriteToggleButton } from "./FavoriteToggleButton";
import { Button } from "@raceiq/client-ui/button";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { SelectAll } from "./SelectAll";
import { LapPaceBars } from "./LapPaceBars";
import { NoteCell } from "./NoteCell";
import { RecordGap } from "./RecordGap";
import { SessionCaptureSplitStatus } from "./SessionCaptureSplitStatus";
import { SessionLapPanel, SessionTimelines, type LapTableControls } from "./SessionLapPanel";
import { SessionResultMeta } from "./SessionResultMeta";
import { SessionRunRow } from "./SessionRunRow";
import { SessionsEmpty, type SessionsEmptyState } from "./SessionsEmpty";
import { SessionType } from "./SessionType";
import type { SessionNames } from "../contracts";
import type { SessionSelectionEvent, SortDir, SortKey } from "./types";
import { useCountLabels } from "./useCountLabels";

type SessionListProps = {
  rows: SessionRow[];
  lapsBySession: Map<number, LapMeta[]>;
  records: ReadonlyMap<string, number>;
  names: SessionNames;
  isLoading: boolean;
  sessionsError: boolean;
  gameId: GameId | null;
  empty: SessionsEmptyState;
  sortKey: SortKey;
  sortDir: SortDir;
  toggleSort: (key: SortKey) => void;
  expandedSessions: Set<number>;
  toggleExpand: (id: number) => void;
  selectedSessions: Set<number>;
  setSelectedSessions: React.Dispatch<React.SetStateAction<Set<number>>>;
  toggleSessionSelection: (id: number, event: SessionSelectionEvent) => void;
  setSelectedLaps: React.Dispatch<React.SetStateAction<Set<number>>>;
  lapTable: LapTableControls;
  saveSessionNotes: (id: number, notes: string) => void;
  analyseSession: (session: SessionMeta) => void;
};

const rowStartedAt = (row: SessionRow) => parseUtcTimestamp(row.kind === "run" ? row.lap.createdAt : row.session.createdAt);

function groupByDay(rows: SessionRow[]): SessionRow[][] {
  const days = new Map<string, SessionRow[]>();
  for (const row of rows) {
    const day = rowStartedAt(row).toDateString();
    const dayRows = days.get(day);
    if (dayRows) dayRows.push(row);
    else days.set(day, [row]);
  }
  return [...days.values()];
}

export function SessionList(props: SessionListProps) {
  const { rows, isLoading, sessionsError, empty, sortKey } = props;
  const counts = useCountLabels();
  if (sessionsError) return null;
  if (isLoading) return <div className="ses-empty">{m.common_loading()}</div>;
  if (rows.length === 0) return <SessionsEmpty {...empty} />;
  const byDate = sortKey === "date";
  return (
    <>
      <ListHeader {...props} />
      {(byDate ? groupByDay(rows) : [rows]).map((group) => (
        <div key={byDate ? rowStartedAt(group[0]!).toDateString() : "all"} className="contents">
          {byDate && (
            <h2 className="ses-day">
              {formatDay(rowStartedAt(group[0]!), getLocale(), "long")}
              <small>{counts.laps(group.reduce((total, row) => total + (row.kind === "run" ? 1 : row.session.lapCount ?? 0), 0))}</small>
            </h2>
          )}
          <div className={`ses-list rounded-app-card bg-app-card ${byDate ? "" : "mt-3"}`}>
            {group.map((row) => row.kind === "run"
              ? <SessionRunRow key={sessionRowKey(row)} session={row.session} lap={row.lap} names={props.names} records={props.records} lapTable={props.lapTable} showDay={!byDate} />
              : <SessionItem key={sessionRowKey(row)} {...props} session={row.session} showDay={!byDate} />)}
          </div>
        </div>
      ))}
    </>
  );
}

function ListHeader({ rows, lapsBySession, sortKey, sortDir, toggleSort, selectedSessions, setSelectedSessions, setSelectedLaps, lapTable: { selectedLaps } }: SessionListProps) {
  const sortButton = (key: SortKey, label: string) => (
    <button type="button" aria-pressed={sortKey === key} onClick={() => toggleSort(key)}>
      {label}{sortKey === key && <span aria-hidden="true">{sortDir === "asc" ? " ↑" : " ↓"}</span>}
    </button>
  );
  return (
    <div className="ses-cols">
      <SelectAll items={rows} lapsBySession={lapsBySession} selectedSessions={selectedSessions} setSelectedSessions={setSelectedSessions} selectedLaps={selectedLaps} setSelectedLaps={setSelectedLaps} />
      {sortButton("date", m.sessions_col_date())}
      {sortButton("track", m.label_track())}
      <span>{m.label_type()}</span>
      {sortButton("laps", m.label_laps())}
      {sortButton("best", m.sessions_col_best_lap())}
      {sortButton("result", m.label_result())}
      <span>{m.sessions_col_notes()}</span>
      <span />
    </div>
  );
}

type SessionItemProps = SessionListProps & { session: SessionMeta; showDay: boolean };

function SessionItem(props: SessionItemProps) {
  const { session, lapsBySession, gameId, expandedSessions, saveSessionNotes, lapTable } = props;
  const laps = lapsBySession.get(session.id) ?? [];
  const isOpen = expandedSessions.has(session.id) && session.processing.state === "ready";
  return (
    <article className="ses-item" data-open={isOpen ? "" : undefined}>
      <SessionItemRow {...props} laps={laps} isOpen={isOpen} />
      {isOpen && (
        <div className="ses-more">
          <SessionTimelines sessions={[session]} laps={laps} gameId={gameId} />
          <SessionLapPanel sessions={[session]} bestLapTime={session.bestLapTime} laps={laps} gameId={gameId} controls={lapTable}>
            <div className="ses-more-note"><NoteCell value={session.notes ?? undefined} onSave={(notes) => saveSessionNotes(session.id, notes)} /></div>
          </SessionLapPanel>
        </div>
      )}
    </article>
  );
}

function sessionBestTime(session: SessionMeta, laps: LapMeta[]): number | null {
  return session.bestLapTime || fastestPaceLap(laps)?.lapTime || null;
}

type SessionItemRowProps = SessionItemProps & { laps: LapMeta[]; isOpen: boolean };

function SessionItemRow(props: SessionItemRowProps) {
  const { session, laps, isOpen, toggleExpand, lapTable, saveSessionNotes } = props;
  const { state } = session.processing;
  const isBlocked = state !== "ready";
  const bestTime = sessionBestTime(session, laps);
  const toggle = () => { if (!isBlocked) toggleExpand(session.id); };
  return (
    // oxlint-disable-next-line a11y/noStaticElementInteractions, a11y/useKeyWithClickEvents: the lap-count button is the keyboard control
    <div
      className="ses-row"
      data-session-row={session.id}
      data-state={isOpen ? "selected" : undefined}
      aria-disabled={isBlocked || undefined}
      aria-busy={state === "queued" || state === "processing" || undefined}
      onClick={toggle}
    >
      <SessionIdentity {...props} />
      <div className="ses-ty"><SessionType type={session.sessionType} /></div>
      <div className="ses-sp">{!isBlocked && <LapPaceBars laps={laps} best={bestTime} selectedLaps={lapTable.selectedLaps} />}</div>
      <SessionBestCell {...props} best={bestTime} isBlocked={isBlocked} />
      <div className="ses-res"><SessionResultMeta session={session} /></div>
      <div className="ses-notes"><NoteCell value={session.notes ?? undefined} onSave={(notes) => saveSessionNotes(session.id, notes)} /></div>
      <SessionRowActions {...props} isBlocked={isBlocked} toggle={toggle} />
    </div>
  );
}

function SessionIdentity({ session, names, selectedSessions, toggleSessionSelection, showDay }: SessionItemProps) {
  const trackPath = `${useGameRoute()}/tracks/${encodeURIComponent(session.trackId)}`;
  const startedAt = parseUtcTimestamp(session.createdAt);
  const trackName = sessionTrackName(session, names);
  const day = formatDay(startedAt, getLocale(), "short");
  const time = formatTime(startedAt, getLocale());
  return (
    <>
      <input type="checkbox" aria-label={`${m.sessions_event_select()} ${trackName}, ${day} ${time}`} checked={selectedSessions.has(session.id)} onClick={(event) => event.stopPropagation()} onChange={(event) => toggleSessionSelection(session.id, event)} />
      <div>{session.trackId && <Link to={trackPath as never} aria-hidden="true" tabIndex={-1} className="block" onClick={(event) => event.stopPropagation()}><SessionTrackOutline trackId={session.trackId} className="ses-trk" /></Link>}</div>
      <div>
        <h3>{session.trackId ? <Link to={trackPath as never} className="hover:text-app-accent hover:underline" onClick={(event) => event.stopPropagation()}>{trackName}</Link> : "–"}</h3>
        <small>{showDay && `${day} `}{time}, {sessionCarName(session, names)}</small>
      </div>
    </>
  );
}

function SessionBestCell({ session, records, lapTable, best, isBlocked }: SessionItemRowProps & { best: number | null; isBlocked: boolean }) {
  return (
    <div>
      {!isBlocked && <BestLap session={session} best={best} record={session.trackId ? records.get(session.trackId) : undefined} />}
      <SessionCaptureSplitStatus status={session.captureSplit} sessionId={session.id} processing={session.processing} onRefreshProcessing={lapTable.refreshProcessingStatus} />
    </div>
  );
}

function SessionRowActions({ session, laps, isOpen, analyseSession, isBlocked, toggle }: SessionItemRowProps & { isBlocked: boolean; toggle: () => void }) {
  const counts = useCountLabels();
  return (
    <div className="ses-act">
      <span className="ses-star"><FavoriteToggleButton target="session" id={session.id} isFavorite={Boolean(session.isFavorite)} /></span>
      <AnalyseButton session={session} analyseSession={analyseSession} />
      <Button className="ses-btn" disabled={isBlocked} aria-expanded={isOpen} onClick={(event) => { event.stopPropagation(); toggle(); }}>{counts.laps(session.lapCount ?? laps.length)}</Button>
    </div>
  );
}

function BestLap({ session, best, record }: { session: SessionMeta; best: number | null; record: number | undefined }) {
  return (
    <>
      <span className="ses-time">{best ? formatLapTime(best) : "–"}</span>
      {session.source === "motec" ? <small>{m.sessions_motec_import()}</small> : best && <RecordGap best={best} record={record} />}
    </>
  );
}
