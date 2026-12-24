import { useId, useState, type CSSProperties } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { SessionNames } from "../contracts";
import { lapRecordKey } from "./events";
import { rowType, sessionCarName, sessionTrackName } from "./helpers";
import { formatDay, formatTime } from "./format";
import { useSessionsPageHost } from "./host";
import { LapPaceBars } from "./LapPaceBars";
import { NoteCell } from "./NoteCell";
import { RecordGap } from "./RecordGap";
import { SessionProcessingStatus } from "./SessionCaptureSplitStatus";
import type { LapTableControls } from "./SessionLapPanel";
import { SessionLapTable } from "./SessionLapTable";
import { SessionType } from "./SessionType";
import { useCountLabels } from "./useCountLabels";

/** One AC EVO free-roam run: a lap of a free-roam visit, listed on its own. */
export type SessionRunProps = {
  session: SessionMeta;
  lap: LapMeta;
  names: SessionNames;
  records: ReadonlyMap<string, number>;
  lapTable: LapTableControls;
};

function useRunRoutePath({ session, lap }: Pick<SessionRunProps, "session" | "lap">): string | null {
  const gameRoute = useSessionsPageHost().useGameRoute();
  const run = lap.freeRoamRun;
  return run ? `${gameRoute}/tracks/${encodeURIComponent(session.trackId)}/${run.kind}/${encodeURIComponent(run.routeId)}` : null;
}

function useRun({ session, lap, records }: SessionRunProps) {
  const [isOpenRequested, setIsOpenRequested] = useState(false);
  const { state } = lap.processing;
  const isBlocked = state !== "ready";
  const key = lapRecordKey(lap, session);
  return {
    isBlocked,
    isBusy: state === "queued" || state === "processing",
    isOpen: isOpenRequested && !isBlocked,
    toggle: () => { if (!isBlocked) setIsOpenRequested((open) => !open); },
    best: lap.isValid && lap.lapTime > 0 ? lap.lapTime : null,
    record: key === undefined ? undefined : records.get(key),
  };
}

/** The run's route, linked to its page on the Tracks catalogue. */
function RunRoute(props: Pick<SessionRunProps, "session" | "lap">) {
  const { m } = useSessionsPageHost();
  const path = useRunRoutePath(props);
  if (!path) return m.sessions_run_no_route();
  return <Link to={path as never} className="hover:text-app-accent hover:underline" onClick={(event) => event.stopPropagation()}>{props.lap.freeRoamRun!.routeName}</Link>;
}

function RunOutline({ session, lap }: Pick<SessionRunProps, "session" | "lap">) {
  const { TrackOutline } = useSessionsPageHost();
  return session.trackId && <TrackOutline trackId={session.trackId} routeId={lap.freeRoamRun?.routeId} className="ses-trk" />;
}

function RunInvalid({ lap }: { lap: LapMeta }) {
  const { m } = useSessionsPageHost();
  return !lap.isValid && <small title={lap.invalidReason}>{m.sessions_lap_invalid()}</small>;
}

function RunType({ session, lap }: { session: SessionMeta; lap: LapMeta }) {
  const { m } = useSessionsPageHost();
  const kind = lap.freeRoamRun?.kind;
  const label = kind === "time-attack" ? m.sessions_activity_time_attack() : kind === "sprint-race" ? m.sessions_activity_sprint_race() : undefined;
  return <SessionType type={rowType({ kind: "run", session, lap })} label={label} />;
}

function RunFavorite({ lap }: { lap: LapMeta }) {
  const { FavoriteToggleButton } = useSessionsPageHost();
  return <span className="ses-star"><FavoriteToggleButton target="lap" id={lap.id} isFavorite={Boolean(lap.isFavorite)} /></span>;
}

/** A run is one lap, so it opens in replay where a session opens its analysis. */
function RunReplayButton({ lap }: { lap: LapMeta }) {
  const { m, Button, useGameRoute } = useSessionsPageHost();
  const gameRoute = useGameRoute();
  const navigate = useNavigate();
  return (
    <Button
      className="ses-btn"
      disabled={lap.telemetryAvailable === false || lap.processing.state !== "ready"}
      title={lap.telemetryAvailable === false ? m.sessions_raw_telemetry_removed() : undefined}
      onClick={(event) => {
        event.stopPropagation();
        void navigate({ to: `${gameRoute}/sessions/${lap.sessionId}/replay/${lap.id}` as never });
      }}
    >
      {m.sessions_replay_lap()}
    </Button>
  );
}

function RunSelect({ session, lap, names, lapTable }: Pick<SessionRunProps, "session" | "lap" | "names" | "lapTable">) {
  const { m } = useSessionsPageHost();
  const label = `${m.sessions_event_select()} ${lap.freeRoamRun?.routeName ?? sessionTrackName(session, names)}`;
  return <input type="checkbox" aria-label={label} checked={lapTable.selectedLaps.has(lap.id)} onClick={(event) => event.stopPropagation()} onChange={() => lapTable.toggleLapSelection(lap.id)} />;
}

function RunLaps({ session, lap, lapTable, best }: Pick<SessionRunProps, "session" | "lap" | "lapTable"> & { best: number | null }) {
  return <div className="min-w-0"><SessionLapTable session={{ ...session, bestLapTime: best ?? undefined }} laps={[lap]} {...lapTable} /></div>;
}

function RunNotes({ lap }: { lap: LapMeta }) {
  const { patchLapNotes, queryKeys } = useSessionsPageHost();
  const queryClient = useQueryClient();
  return (
    <NoteCell
      value={lap.notes ?? undefined}
      onSave={(notes) => {
        void patchLapNotes(lap.id, notes || null);
        void queryClient.invalidateQueries({ queryKey: queryKeys.laps });
      }}
    />
  );
}

/** A run as a list row, laid out like a session row. */
export function SessionRunRow(props: SessionRunProps & { /** Rows outside a day group name their day. */ showDay: boolean }) {
  const { session, lap, names, lapTable, showDay } = props;
  const { Button, formatLapTime, getLocale } = useSessionsPageHost();
  const counts = useCountLabels();
  const { isBlocked, isBusy, isOpen, toggle, best, record } = useRun(props);
  const path = useRunRoutePath(props);
  const startedAt = parseUtcTimestamp(lap.createdAt);
  const outline = <RunOutline session={session} lap={lap} />;
  return (
    <article className="ses-item" data-open={isOpen ? "" : undefined}>
      {/* oxlint-disable-next-line a11y/noStaticElementInteractions, a11y/useKeyWithClickEvents: the lap-count button is the keyboard control */}
      <div className="ses-row" data-session-row={session.id} data-free-roam-run={lap.freeRoamRun?.kind ?? "none"} data-state={isOpen ? "selected" : undefined} aria-disabled={isBlocked || undefined} aria-busy={isBusy || undefined} onClick={toggle}>
        <RunSelect {...props} />
        <div>{path ? <Link to={path as never} aria-hidden="true" tabIndex={-1} className="block" onClick={(event) => event.stopPropagation()}>{outline}</Link> : outline}</div>
        <div>
          <h3><RunRoute session={session} lap={lap} /></h3>
          <small>{showDay && `${formatDay(startedAt, getLocale(), "short")} `}{formatTime(startedAt, getLocale())}, {sessionTrackName(session, names)}, {sessionCarName(session, names)}</small>
        </div>
        <div className="ses-ty"><RunType session={session} lap={lap} /></div>
        <div className="ses-sp">{!isBlocked && <LapPaceBars laps={[lap]} best={best} selectedLaps={lapTable.selectedLaps} />}</div>
        <div>
          {!isBlocked && <><span className="ses-time">{formatLapTime(lap.lapTime)}</span><RunInvalid lap={lap} />{best && <RecordGap best={best} record={record} />}</>}
          <SessionProcessingStatus processing={lap.processing} onRefresh={lapTable.refreshProcessingStatus} />
        </div>
        <div className="ses-res" />
        <div className="ses-notes"><RunNotes lap={lap} /></div>
        <div className="ses-act">
          <RunFavorite lap={lap} />
          <RunReplayButton lap={lap} />
          <Button className="ses-btn" disabled={isBlocked} aria-expanded={isOpen} onClick={(event) => { event.stopPropagation(); toggle(); }}>{counts.laps(1)}</Button>
        </div>
      </div>
      {isOpen && <div className="ses-more"><RunLaps session={session} lap={lap} lapTable={lapTable} best={best} /><div className="ses-more-note"><RunNotes lap={lap} /></div></div>}
    </article>
  );
}

/** A run as an event card, laid out like a session event with one stage. */
export function SessionRunCard(props: SessionRunProps & { highlighted: boolean }) {
  const { session, lap, names, highlighted } = props;
  const { getLocale } = useSessionsPageHost();
  const headingId = useId();
  const startedAt = parseUtcTimestamp(lap.createdAt);
  const when = `${formatDay(startedAt, getLocale(), highlighted ? "long" : "short")}, ${formatTime(startedAt, getLocale())}`;
  const outline = <RunOutline session={session} lap={lap} />;
  const heading = <h2 id={headingId}><RunRoute session={session} lap={lap} /></h2>;
  const trackName = sessionTrackName(session, names);
  const carName = sessionCarName(session, names);
  return (
    <article aria-labelledby={headingId} data-session-run={lap.id} className={highlighted ? "ses-hero" : "ses-ev"}>
      {highlighted ? (
        <>
          {outline}
          {heading}
          <p className="ses-lead">{trackName}<br />{when}, {carName}</p>
          <RunStage {...props} />
        </>
      ) : (
        <>
          <div className="ses-ev-trk">{outline}</div>
          <div>
            {heading}
            <p>{trackName}</p>
            <p className="ses-dim">{when}</p>
            <p className="ses-dim">{carName}</p>
          </div>
          <div><RunStage {...props} /></div>
        </>
      )}
    </article>
  );
}

function RunStage(props: SessionRunProps) {
  const { session, lap, lapTable } = props;
  const { m, formatLapTime } = useSessionsPageHost();
  const counts = useCountLabels();
  const panelId = useId();
  const { isBlocked, isBusy, isOpen, toggle, best, record } = useRun(props);
  return (
    <>
      <div className="ses-stages" style={{ "--n": 1 } as CSSProperties}>
        {/* oxlint-disable-next-line a11y/noStaticElementInteractions, a11y/useKeyWithClickEvents: the lap-count button is the keyboard control */}
        <div className="ses-stage" data-free-roam-run={lap.freeRoamRun?.kind ?? "none"} data-state={isOpen ? "open" : "closed"} data-wide="" data-blocked={isBlocked ? "" : undefined} aria-busy={isBusy || undefined} onClick={toggle}>
          <div className="ses-head">
            <div className="ses-line"><RunType session={session} lap={lap} /></div>
            {!isBlocked && (
              <>
                <span className={`ses-time ${best !== null && best === record ? "ses-best" : ""}`}>{formatLapTime(lap.lapTime)}</span>
                <span className="ses-sub"><RunInvalid lap={lap} />{best && <RecordGap best={best} record={record} />}</span>
              </>
            )}
            <SessionProcessingStatus processing={lap.processing} onRefresh={lapTable.refreshProcessingStatus} />
          </div>
          {!isBlocked && <LapPaceBars laps={[lap]} best={best} selectedLaps={lapTable.selectedLaps} />}
          <div className="ses-line ses-foot">
            <div>
              <RunSelect {...props} />
              <button type="button" className="ses-link" disabled={isBlocked} aria-expanded={isOpen} aria-controls={isOpen ? panelId : undefined} onClick={(event) => { event.stopPropagation(); toggle(); }}>{isOpen ? m.sessions_hide_laps() : counts.laps(1)}</button>
            </div>
            <div><RunFavorite lap={lap} /><RunReplayButton lap={lap} /></div>
          </div>
        </div>
      </div>
      {isOpen && (
        <div id={panelId} data-session-panel className="ses-panel">
          <RunLaps session={session} lap={lap} lapTable={lapTable} best={best} />
          <div className="ses-panel-note"><RunNotes lap={lap} /></div>
        </div>
      )}
    </>
  );
}
