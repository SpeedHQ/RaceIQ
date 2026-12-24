import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { useId } from "react";
import { type SessionEvent, type SessionRun, type SessionStage } from "./events";
import { sessionCarName, sessionTrackName } from "./helpers";
import { useSessionsPageHost } from "./host";
import { MotecBadge } from "./MotecBadge";
import { NoteCell } from "./NoteCell";
import type { SessionEventListProps } from "./SessionEventList";
import { SessionLapPanel, type LapTableControls } from "./SessionLapPanel";
import { SessionStageCard } from "./SessionStageCard";

type SessionEventCardProps = Pick<SessionEventListProps, "names" | "records" | "gameId" | "setOpenSessionId" | "selectedSessions" | "toggleRunSelection" | "saveSessionNotes" | "analyseSession" | "changeBoundary"> & {
  event: SessionEvent;
  open: { stage: SessionStage; run: SessionRun } | null;
  highlighted: boolean;
  lapTable: LapTableControls;
};

const STAGE_COLUMNS = ["", "", "@3xl/workspace:grid-cols-2", "@3xl/workspace:grid-cols-3", "@3xl/workspace:grid-cols-4"];

export function SessionEventCard({ event, open, highlighted, names, records, gameId, setOpenSessionId, selectedSessions, toggleRunSelection, lapTable, saveSessionNotes, analyseSession, changeBoundary }: SessionEventCardProps) {
  const headingId = useId();
  const panelId = useId();
  const openRun = open && !isRunBlocked(open.run) ? open : null;
  const classes = eventCardClasses(highlighted);
  return (
    <article
      aria-labelledby={headingId}
      data-session-event={event.id}
      data-game-brand={gameId ?? undefined}
      className={classes.article}
    >
      <div className={classes.grid}>
        <EventHeading event={event} names={names} highlighted={highlighted} headingId={headingId} />
        <EventStages event={event} openRun={openRun} panelId={panelId} records={records} selectedSessions={selectedSessions} toggleRunSelection={toggleRunSelection} setOpenSessionId={setOpenSessionId} refreshProcessingStatus={lapTable.refreshProcessingStatus} analyseSession={analyseSession} />
      </div>
      {openRun && <EventPanel id={panelId} event={event} run={openRun.run} gameId={gameId} lapTable={lapTable} saveSessionNotes={saveSessionNotes} changeBoundary={changeBoundary} />}
    </article>
  );
}

function EventHeading({ event, names, highlighted, headingId }: Pick<SessionEventCardProps, "event" | "names" | "highlighted"> & { headingId: string }) {
  const { TrackOutline, getLocale } = useSessionsPageHost();
  const first = event.sessions[0]!;
  const trackName = sessionTrackName(first, names) || "—";
  const startedAt = parseUtcTimestamp(first.createdAt);
  return (
    <header className="flex min-w-0 items-center gap-4">
      {first.trackId && <TrackOutline trackId={first.trackId} className={`shrink-0 text-(--brand-color) ${highlighted ? "h-20 w-28" : "h-12 w-16"}`} />}
      <div className="min-w-0">
        <time dateTime={startedAt.toISOString()} className="text-app-label text-app-text/90">
          {startedAt.toLocaleString(getLocale(), { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })}
        </time>
        <h2 id={headingId} className={`truncate font-semibold text-app-text ${highlighted ? "text-xl" : "text-base"}`} title={trackName}>{trackName}</h2>
        <p className="flex items-center gap-2 text-sm text-app-text/90">
          <span className="truncate">{sessionCarName(first, names)}</span>
          {first.source === "motec" && <MotecBadge />}
        </p>
      </div>
    </header>
  );
}

type EventStagesProps = Pick<SessionEventCardProps, "event" | "records" | "selectedSessions" | "toggleRunSelection" | "setOpenSessionId" | "analyseSession"> & {
  openRun: SessionEventCardProps["open"];
  panelId: string;
  refreshProcessingStatus: () => void;
};

function EventStages({ event, openRun, panelId, records, selectedSessions, toggleRunSelection, setOpenSessionId, refreshProcessingStatus, analyseSession }: EventStagesProps) {
  const first = event.sessions[0]!;
  return (
    <div className={`grid min-w-0 gap-2 ${STAGE_COLUMNS[event.stages.length]}`}>
      {event.stages.map((stage) => {
        const isOpen = openRun?.stage === stage;
        const run = isOpen ? openRun.run : stage.bestRun;
        return (
          <SessionStageCard
            key={stage.kind}
            stage={stage}
            run={run}
            isOpen={isOpen}
            isBlocked={isRunBlocked(run)}
            panelId={panelId}
            wide={event.stages.length === 1}
            record={first.trackId ? records.get(first.trackId) : undefined}
            selected={run.sessions.every((session) => selectedSessions.has(session.id))}
            toggleSelection={() => toggleRunSelection(run)}
            showRun={(next) => setOpenSessionId(next?.sessions[0]!.id)}
            refreshProcessingStatus={refreshProcessingStatus}
            analyseSession={analyseSession}
          />
        );
      })}
    </div>
  );
}

function eventCardClasses(highlighted: boolean) {
  const layout = highlighted ? "" : "@3xl/workspace:grid-cols-[20rem_minmax(0,1fr)] @3xl/workspace:items-center";
  return {
    article: `min-w-0 shrink-0 overflow-hidden rounded-xl border border-app-border ${highlighted ? "bg-linear-to-r from-(--brand-surface-start) to-app-surface" : "bg-app-surface"}`,
    grid: `grid ${highlighted ? "gap-4 p-4" : "gap-3 p-3"} ${layout}`,
  };
}

function EventPanel({ id, event, run, gameId, lapTable, saveSessionNotes, changeBoundary }: Pick<SessionEventCardProps, "event" | "gameId" | "lapTable" | "saveSessionNotes" | "changeBoundary"> & { id: string; run: SessionRun }) {
  return (
    <div id={id} data-session-panel className="border-t border-app-border bg-app-bg/40">
      <RunNotes event={event} run={run} saveSessionNotes={saveSessionNotes} changeBoundary={changeBoundary} />
      <SessionLapPanel key={run.sessions[0]!.id} sessions={run.sessions} bestLapTime={run.bestLapTime ?? undefined} laps={run.laps} gameId={gameId} controls={lapTable} />
    </div>
  );
}

function isRunBlocked(run: SessionRun): boolean {
  return run.sessions.every((session) => session.processing.state !== "ready");
}

function RunNotes({ event, run, saveSessionNotes, changeBoundary }: { event: SessionEvent; run: SessionRun } & Pick<SessionEventListProps, "saveSessionNotes" | "changeBoundary">) {
  const { m, Button } = useSessionsPageHost();
  const first = run.sessions[0]!;
  const noted = run.sessions.filter((session) => session.notes);
  const noteTargets = noted.length > 0 ? noted : [first];
  const startsEvent = event.sessions[0]!.id === first.id;
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-2">
      {noteTargets.map((session) => <div key={session.id} className="w-full min-w-0 @3xl/workspace:w-80"><NoteCell value={session.notes ?? undefined} onSave={(notes) => saveSessionNotes(session.id, notes)} /></div>)}
      {run.sessions.length > 1 && <span className="text-app-label text-app-text/90">{m.sessions_event_joined({ count: run.sessions.length })}</span>}
      <div className="ml-auto empty:hidden">
        {!startsEvent && <Button variant="app-outline" size="app-sm" onClick={() => changeBoundary(first.id, "start")}>{m.sessions_event_split()}</Button>}
        {startsEvent && event.canMergeWithPrevious && <Button variant="app-outline" size="app-sm" onClick={() => changeBoundary(first.id, "join")}>{m.sessions_event_merge()}</Button>}
      </div>
    </div>
  );
}
