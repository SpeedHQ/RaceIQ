import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { useId } from "react";
import { AnalyseButton } from "./AnalyseButton";
import { analysisSession, isRunBlocked, type SessionEvent, type SessionRun, type SessionStage } from "./events";
import { formatTime } from "./format";
import { getLocale } from "@raceiq/client-platform/runtime";
import { SessionTrackOutline } from "./SessionTrackOutline";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { NoteCell } from "./NoteCell";
import type { SessionEventListProps } from "./SessionEventList";
import { SessionLapPanel, SessionTimelines, type LapTableControls } from "./SessionLapPanel";
import { SessionStageCard } from "./SessionStageCard";
import { useStageLabel } from "./SessionType";
import { useCountLabels } from "./useCountLabels";
import { useEventHeading, useEventSummary } from "./useEventSummary";
import type { CardSelection } from "./useSelectedItem";

type SessionEventCardProps = Pick<SessionEventListProps, "names" | "records" | "gameId" | "isSplit" | "setOpenSessionId" | "selectedSessions" | "toggleRunSelection" | "saveSessionNotes" | "analyseSession" | "changeBoundary"> & {
  event: SessionEvent;
  open: { stage: SessionStage; run: SessionRun } | null;
  selection: CardSelection;
  lapTable: LapTableControls;
};

export function SessionEventCard({ selection, ...props }: SessionEventCardProps) {
  const { event, names } = props;
  const headingId = useId();
  const { trackName, carName, when } = useEventHeading(event, names, "short");
  const summary = useEventSummary(event);
  const { trackId } = event.sessions[0]!;
  return (
    <article aria-labelledby={headingId} data-session-event={event.id} className="ses-ev rounded-app-card bg-app-card" {...selection}>
      <div className="ses-ev-trk">{trackId && <SessionTrackOutline trackId={trackId} className="ses-trk" />}</div>
      <div>
        <h2 id={headingId}>{trackName}</h2>
        <p>{summary}</p>
        <p className="ses-dim">{when}, {carName}</p>
        <MergeButton {...props} />
      </div>
      <div className="ses-ev-stages"><EventDetails {...props} /></div>
    </article>
  );
}

function MergeButton({ event, changeBoundary }: Pick<SessionEventCardProps, "event" | "changeBoundary">) {
  if (!event.canMergeWithPrevious) return null;
  return <button type="button" className="ses-link ses-merge" onClick={() => changeBoundary(event.sessions[0]!.id, "join")}>{m.sessions_event_merge()}</button>;
}

function EventDetails({ event, open, records, gameId, isSplit, setOpenSessionId, selectedSessions, toggleRunSelection, lapTable, saveSessionNotes, analyseSession, changeBoundary }: Omit<SessionEventCardProps, "selection">) {
  const openRun = open && !isRunBlocked(open.run) ? open : null;
  const panelId = openRun ? eventPanelId(openRun.run) : undefined;
  return (
    <>
      <EventStages event={event} open={openRun} panelId={panelId} records={records} selectedSessions={selectedSessions} toggleRunSelection={toggleRunSelection} setOpenSessionId={setOpenSessionId} refreshProcessingStatus={lapTable.refreshProcessingStatus} selectedLaps={lapTable.selectedLaps} analyseSession={analyseSession} />
      {openRun && !isSplit && <EventPanel event={event} stage={openRun.stage} run={openRun.run} gameId={gameId} lapTable={lapTable} setOpenSessionId={setOpenSessionId} saveSessionNotes={saveSessionNotes} analyseSession={analyseSession} changeBoundary={changeBoundary} />}
    </>
  );
}

type EventStagesProps = Pick<SessionEventCardProps, "event" | "records" | "selectedSessions" | "toggleRunSelection" | "setOpenSessionId" | "analyseSession"> & {
  open: SessionEventCardProps["open"];
  panelId: string | undefined;
  refreshProcessingStatus: () => void;
  selectedLaps: ReadonlySet<number>;
};

function EventStages({ event, open, panelId, records, selectedSessions, toggleRunSelection, setOpenSessionId, refreshProcessingStatus, selectedLaps, analyseSession }: EventStagesProps) {
  const { trackId } = event.sessions[0]!;
  return (
    <div className="ses-stages">
      {event.stages.map((stage) => {
        const isOpen = open?.stage === stage;
        const run = isOpen ? open.run : stage.bestRun;
        return (
          <SessionStageCard
            key={stage.kind}
            stage={stage}
            isOpen={isOpen}
            isBlocked={isRunBlocked(run)}
            panelId={panelId}
            record={trackId ? records.get(trackId) : undefined}
            selected={run.sessions.every((session) => selectedSessions.has(session.id))}
            selectedLaps={selectedLaps}
            toggleSelection={() => toggleRunSelection(run)}
            toggle={() => setOpenSessionId(isOpen ? undefined : run.sessions[0]!.id)}
            refreshProcessingStatus={refreshProcessingStatus}
            analyseSession={analyseSession}
          />
        );
      })}
    </div>
  );
}

const eventPanelId = (run: SessionRun) => `session-laps-${run.sessions[0]!.id}`;

type EventPanelProps = Pick<SessionEventCardProps, "event" | "gameId" | "lapTable" | "setOpenSessionId" | "saveSessionNotes" | "analyseSession" | "changeBoundary"> & { stage: SessionStage; run: SessionRun };

/** The laps of the open attempt: under its card, or in the selected event beside the list. */
export function EventPanel({ event, stage, run, gameId, lapTable, setOpenSessionId, saveSessionNotes, analyseSession, changeBoundary }: EventPanelProps) {
  const stageLabel = useStageLabel();
  const first = run.sessions[0]!;
  const noted = run.sessions.filter((session) => session.notes);
  return (
    <div id={eventPanelId(run)} data-session-panel className="ses-panel">
      <SessionTimelines sessions={run.sessions} laps={run.laps} gameId={gameId} />
      <div className="ses-panel-head">
        <h3>{m.sessions_stage_laps({ stage: stageLabel(stage.kind, first.sessionType) })}</h3>
        {stage.runs.length > 1 && <AttemptPicker runs={stage.runs} shown={run} showRun={(next) => setOpenSessionId(next.sessions[0]!.id)} />}
      </div>
      <div className="ses-panel-act">
        <AnalyseButton session={analysisSession(run)} primary analyseSession={analyseSession} />
        {event.sessions[0]!.id !== first.id && <Button className="ses-btn" onClick={() => changeBoundary(first.id, "start")}>{m.sessions_event_split()}</Button>}
        {run.sessions.length > 1 && <span className="ses-dim">{m.sessions_event_joined({ count: run.sessions.length })}</span>}
      </div>
      <SessionLapPanel key={first.id} sessions={run.sessions} bestLapTime={run.bestLapTime ?? undefined} laps={run.laps} gameId={gameId} controls={lapTable}>
        {(noted.length > 0 ? noted : [first]).map((session: SessionMeta) => <div key={session.id} className="ses-panel-note"><NoteCell value={session.notes ?? undefined} onSave={(notes) => saveSessionNotes(session.id, notes)} /></div>)}
      </SessionLapPanel>
    </div>
  );
}

function AttemptPicker({ runs, shown, showRun }: { runs: SessionRun[]; shown: SessionRun; showRun: (run: SessionRun) => void }) {
  const counts = useCountLabels();
  return (
    <div role="group" aria-label={m.sessions_event_attempts()} className="ses-tries">
      {runs.map((run, index) => {
        const startedAt = formatTime(parseUtcTimestamp(run.sessions[0]!.createdAt), getLocale());
        const summary = `${run.bestLapTime ? formatLapTime(run.bestLapTime) : m.sessions_no_time()}, ${counts.laps(run.laps.length)}`;
        return (
          <button key={run.sessions[0]!.id} type="button" aria-label={`${m.sessions_event_attempt()} ${index + 1}, ${startedAt}, ${summary}`} aria-pressed={run === shown} onClick={() => showRun(run)}>
            <b>{startedAt}</b><span>{summary}</span>
          </button>
        );
      })}
    </div>
  );
}
