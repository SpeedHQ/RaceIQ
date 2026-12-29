import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useSessionRecap } from "@raceiq/client-platform/hooks/session-queries";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { useId, type ReactNode } from "react";
import { analysisSession, findOpenRun, isRunBlocked, type SessionEvent, type SessionStage } from "./events";
import { formatDay, formatSectorTime, formatTime } from "./format";
import { sessionCarName, sessionTrackName, type SessionListItem } from "./helpers";
import { EventPanel } from "./SessionEventCard";
import type { SessionEventListProps } from "./SessionEventList";
import { RunInvalid, RunOutline, RunPanel, RunRoute, RunType, runBest } from "./SessionRunRow";
import { SessionTrackOutline } from "./SessionTrackOutline";
import { useStageLabel } from "./SessionType";
import { useEventHeading, useEventSummary } from "./useEventSummary";

type FocusProps = Pick<SessionEventListProps, "names" | "records" | "lapTable">;
type EventFocusProps = FocusProps & Pick<SessionEventListProps, "gameId" | "StintTable" | "openSessionId" | "setOpenSessionId" | "saveSessionNotes" | "analyseSession" | "changeBoundary">;

/** The selected item of the Events view in full: its track, best times, best sectors, open laps and stints. */
export function SessionFocusCard({ item, ...props }: EventFocusProps & { item: SessionListItem }) {
  const { names, records, lapTable } = props;
  return item.kind === "event" ? <EventFocus event={item.event} {...props} /> : <RunFocus session={item.session} lap={item.lap} names={names} records={records} lapTable={lapTable} />;
}

function FocusFrame({ heading, summary, details, children }: { heading: ReactNode; summary: string; details: string; children: ReactNode }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} data-session-focus className="ses-focus rounded-app-card bg-app-card">
      <h2 id={headingId}>{heading}</h2>
      <p>{summary}</p>
      <p className="ses-dim">{details}</p>
      {children}
    </section>
  );
}

function EventFocus({ event, names, records, gameId, StintTable, openSessionId, ...panel }: EventFocusProps & { event: SessionEvent }) {
  const stageLabel = useStageLabel();
  const summary = useEventSummary(event);
  const { trackName, carName, when } = useEventHeading(event, names, "long");
  const { trackId } = event.sessions[0]!;
  const open = findOpenRun(event, openSessionId);
  const stageName = (stage: SessionStage) => stageLabel(stage.kind, stage.bestRun.sessions[0]!.sessionType);
  const stages = event.stages.filter((stage) => !isRunBlocked(stage.bestRun));
  const stintSources = stages.flatMap((stage) => stage.bestRun.sessions
    .filter((session) => session.processing.state === "ready")
    .map((session) => ({ sessionId: session.id, label: event.stages.length > 1 ? stageName(stage) : undefined })));
  return (
    <FocusFrame heading={trackName} summary={summary} details={`${when}, ${carName}`}>
      {trackId && <SessionTrackOutline trackId={trackId} className="ses-trk" />}
      {stages.length > 0 && (
        <dl className="ses-nums">
          {stages.map((stage) => <StageNumbers key={stage.kind} stage={stage} name={stageName(stage)} record={trackId ? records.get(trackId) : undefined} gameId={gameId} />)}
        </dl>
      )}
      {open && !isRunBlocked(open.run) && <EventPanel event={event} stage={open.stage} run={open.run} gameId={gameId} {...panel} />}
      <StintTable gameId={gameId} sources={stintSources} className="mt-6" />
    </FocusFrame>
  );
}

function StageNumbers({ stage, name, record, gameId }: { stage: SessionStage; name: string; record: number | undefined; gameId: GameId | null }) {
  const { bestLapTime } = stage.bestRun;
  const session = analysisSession(stage.bestRun);
  const { data: recap } = useSessionRecap(session.processing.state === "ready" ? session.id : null, gameId);
  return (
    <div>
      <dt>{name}</dt>
      <dd className={bestLapTime !== null && bestLapTime === record ? "ses-best" : undefined}><DotNumber value={bestLapTime ? formatLapTime(bestLapTime) : m.sessions_event_no_time()} /></dd>
      {recap?.sectors && recap.sectors.length > 0 && (
        <dd className="ses-secs">
          {recap.sectors.map((sector) => <span key={sector.index} className={sector.status === "record" ? "ses-best" : undefined}><i>S{sector.index}</i> {formatSectorTime(sector.sessionBestSec)}</span>)}
        </dd>
      )}
    </div>
  );
}

/** A run is one lap of a free-roam visit; recap and stints describe the whole visit, so a run shows neither. */
function RunFocus({ session, lap, names, records, lapTable }: FocusProps & { session: SessionMeta; lap: LapMeta }) {
  const startedAt = parseUtcTimestamp(lap.createdAt);
  const { best, record } = runBest({ session, lap, records });
  return (
    <FocusFrame
      heading={<RunRoute session={session} lap={lap} />}
      summary={sessionTrackName(session, names)}
      details={`${formatDay(startedAt, getLocale(), "long")}, ${formatTime(startedAt, getLocale())}, ${sessionCarName(session, names)}`}
    >
      <RunOutline session={session} lap={lap} />
      {lap.processing.state === "ready" && (
        <dl className="ses-nums">
          <div>
            <dt><RunType session={session} lap={lap} /></dt>
            <dd className={best !== null && best === record ? "ses-best" : undefined}><DotNumber value={formatLapTime(lap.lapTime)} /></dd>
            {!lap.isValid && <dd className="ses-secs"><RunInvalid lap={lap} /></dd>}
          </div>
        </dl>
      )}
      {lap.processing.state === "ready" && <RunPanel session={session} lap={lap} lapTable={lapTable} best={best} />}
    </FocusFrame>
  );
}
