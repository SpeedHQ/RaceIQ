import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { useId, type CSSProperties } from "react";
import { AnalyseButton } from "./AnalyseButton";
import { analysisSession, type SessionEvent, type SessionRun, type SessionStage } from "./events";
import { formatDay, formatList, formatPosition, formatTime } from "./format";
import { sessionCarName, sessionTrackName } from "./helpers";
import { useSessionsPageHost } from "./host";
import { NoteCell } from "./NoteCell";
import type { SessionEventListProps } from "./SessionEventList";
import { SessionLapPanel, type LapTableControls } from "./SessionLapPanel";
import { resultPosition, useRetirementLabel } from "./SessionResultMeta";
import { SessionStageCard } from "./SessionStageCard";
import { useStageLabel } from "./SessionType";
import { useCountLabels } from "./useCountLabels";

type SessionEventCardProps = Pick<SessionEventListProps, "names" | "records" | "gameId" | "setOpenSessionId" | "selectedSessions" | "toggleRunSelection" | "saveSessionNotes" | "analyseSession" | "changeBoundary"> & {
  event: SessionEvent;
  open: { stage: SessionStage; run: SessionRun } | null;
  highlighted: boolean;
  lapTable: LapTableControls;
};

export function SessionEventCard(props: SessionEventCardProps) {
  const { event, highlighted, gameId } = props;
  const headingId = useId();
  const Content = highlighted ? HighlightedEvent : ListedEvent;
  return (
    <article aria-labelledby={headingId} data-session-event={event.id} data-game-brand={gameId ?? undefined} className={highlighted ? "ses-hero" : "ses-ev"}>
      <Content {...props} headingId={headingId} />
    </article>
  );
}

type EventContentProps = SessionEventCardProps & { headingId: string };

function HighlightedEvent({ headingId, ...props }: EventContentProps) {
  const { trackName, carName, when } = useEventHeading(props, "long");
  const summary = useEventSummary(props.event);
  return (
    <>
      <EventOutline event={props.event} />
      <h2 id={headingId}>{trackName}</h2>
      <p className="ses-lead">{summary}<br />{when}, {carName}<br /><MergeButton {...props} /></p>
      <EventDetails {...props} />
    </>
  );
}

function ListedEvent({ headingId, ...props }: EventContentProps) {
  const { trackName, carName, when } = useEventHeading(props, "short");
  const summary = useEventSummary(props.event);
  return (
    <>
      <div className="ses-ev-trk"><EventOutline event={props.event} /></div>
      <div>
        <h2 id={headingId}>{trackName}</h2>
        <p>{summary}</p>
        <p className="ses-dim">{when}</p>
        <p className="ses-dim">{carName}</p>
        <MergeButton {...props} />
      </div>
      <div><EventDetails {...props} /></div>
    </>
  );
}

function useEventHeading({ event, names }: Pick<SessionEventCardProps, "event" | "names">, dayStyle: "long" | "short") {
  const { getLocale } = useSessionsPageHost();
  const first = event.sessions[0]!;
  const startedAt = parseUtcTimestamp(first.createdAt);
  return {
    trackName: sessionTrackName(first, names) || "–",
    carName: sessionCarName(first, names),
    when: `${formatDay(startedAt, getLocale(), dayStyle)}, ${formatTime(startedAt, getLocale())}`,
  };
}

function EventOutline({ event }: { event: SessionEvent }) {
  const { TrackOutline } = useSessionsPageHost();
  const { trackId } = event.sessions[0]!;
  return trackId && <TrackOutline trackId={trackId} className="ses-trk" />;
}

function MergeButton({ event, changeBoundary }: Pick<SessionEventCardProps, "event" | "changeBoundary">) {
  const { m } = useSessionsPageHost();
  if (!event.canMergeWithPrevious) return null;
  return <button type="button" className="ses-link ses-merge" onClick={() => changeBoundary(event.sessions[0]!.id, "join")}>{m.sessions_event_merge()}</button>;
}

function EventDetails({ event, open, records, gameId, setOpenSessionId, selectedSessions, toggleRunSelection, lapTable, saveSessionNotes, analyseSession, changeBoundary }: SessionEventCardProps) {
  const panelId = useId();
  const openRun = open && !isRunBlocked(open.run) ? open : null;
  return (
    <>
      <EventStages event={event} openStage={openRun?.stage} panelId={panelId} records={records} selectedSessions={selectedSessions} toggleRunSelection={toggleRunSelection} setOpenSessionId={setOpenSessionId} refreshProcessingStatus={lapTable.refreshProcessingStatus} selectedLaps={lapTable.selectedLaps} analyseSession={analyseSession} />
      {openRun && <EventPanel id={panelId} event={event} stage={openRun.stage} run={openRun.run} gameId={gameId} lapTable={lapTable} setOpenSessionId={setOpenSessionId} saveSessionNotes={saveSessionNotes} analyseSession={analyseSession} changeBoundary={changeBoundary} />}
    </>
  );
}

/** One line on how the event went. Only a confirmed result is called a finish; otherwise it is where the recording last saw the car. */
function useEventSummary(event: SessionEvent): string {
  const { m } = useSessionsPageHost();
  const lapsSummary = useLapsSummary();
  const raceSummary = useRaceSummary();
  if (event.sessions.every((session) => session.processing.state === "queued" || session.processing.state === "processing")) return m.sessions_event_processing();
  const race = event.stages.find((stage) => stage.kind === "race")?.bestRun;
  return race ? raceSummary(race) : lapsSummary(event);
}

function useLapsSummary(): (event: SessionEvent) => string {
  const { m, getLocale } = useSessionsPageHost();
  const stageLabel = useStageLabel();
  const counts = useCountLabels();
  return (event) => {
    const locale = getLocale();
    const lapCount = event.sessions.reduce((total, session) => total + (session.lapCount ?? 0), 0);
    const labels = event.stages.map((stage) => stageLabel(stage.kind, stage.runs[0]!.sessions[0]!.sessionType));
    return m.sessions_event_laps_of({ laps: counts.laps(lapCount), stages: formatList(locale === "en" ? labels.map((label) => label.toLowerCase()) : labels, locale) });
  };
}

function useRaceSummary(): (race: SessionRun) => string {
  const { m, getLocale } = useSessionsPageHost();
  const retirementLabel = useRetirementLabel();
  return (race) => {
    const locale = getLocale();
    const result = race.sessions.findLast((session) => resultPosition(session) !== null);
    if (result?.finishingPosition == null) return m.sessions_event_no_position();
    const position = formatPosition(result.finishingPosition, locale);
    const retirement = retirementLabel(result);
    if (retirement) return `${retirement}, P${result.finishingPosition}`;
    if (result.resultOutcomeStatus !== "confirmed" || result.resultClassification !== "finished") return m.sessions_event_last_seen({ position });
    return finishSummary(m, result.finishingPosition, position, result.qualifyingPosition == null ? null : formatPosition(result.qualifyingPosition, locale));
  };
}

function finishSummary(m: ReturnType<typeof useSessionsPageHost>["m"], place: number, position: string, qualified: string | null): string {
  if (place === 1) {
    if (qualified === null) return m.sessions_event_won();
    return qualified === position ? m.sessions_event_won_held({ qualified }) : m.sessions_event_won_from({ qualified });
  }
  if (qualified === null) return m.sessions_event_finished({ position });
  return qualified === position ? m.sessions_event_finished_held({ position, qualified }) : m.sessions_event_finished_from({ position, qualified });
}

type EventStagesProps = Pick<SessionEventCardProps, "event" | "records" | "selectedSessions" | "toggleRunSelection" | "setOpenSessionId" | "analyseSession"> & {
  openStage: SessionStage | undefined;
  panelId: string;
  refreshProcessingStatus: () => void;
  selectedLaps: ReadonlySet<number>;
};

function EventStages({ event, openStage, panelId, records, selectedSessions, toggleRunSelection, setOpenSessionId, refreshProcessingStatus, selectedLaps, analyseSession }: EventStagesProps) {
  const { trackId } = event.sessions[0]!;
  return (
    <div className="ses-stages" style={{ "--n": event.stages.length } as CSSProperties}>
      {event.stages.map((stage) => {
        const isOpen = openStage === stage;
        const run = stage.bestRun;
        return (
          <SessionStageCard
            key={stage.kind}
            stage={stage}
            isOpen={isOpen}
            isBlocked={isRunBlocked(run)}
            panelId={panelId}
            wide={event.stages.length === 1}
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

function isRunBlocked(run: SessionRun): boolean {
  return run.sessions.every((session) => session.processing.state !== "ready");
}

type EventPanelProps = Pick<SessionEventCardProps, "event" | "gameId" | "lapTable" | "setOpenSessionId" | "saveSessionNotes" | "analyseSession" | "changeBoundary"> & { id: string; stage: SessionStage; run: SessionRun };

function EventPanel({ id, event, stage, run, gameId, lapTable, setOpenSessionId, saveSessionNotes, analyseSession, changeBoundary }: EventPanelProps) {
  const { m, Button } = useSessionsPageHost();
  const stageLabel = useStageLabel();
  const first = run.sessions[0]!;
  const noted = run.sessions.filter((session) => session.notes);
  return (
    <div id={id} data-session-panel className="ses-panel">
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
  const { m, formatLapTime, getLocale } = useSessionsPageHost();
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
