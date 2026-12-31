import { useId, useState, type ComponentProps } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { SessionNames } from "../contracts";
import { lapRecordKey } from "./events";
import { rowType, sessionCarName, sessionTrackName } from "./helpers";
import { formatDay, formatTime } from "./format";
import { m } from "@raceiq/client-platform/messages";
import { SessionTrackOutline } from "./SessionTrackOutline";
import { FavoriteToggleButton } from "./FavoriteToggleButton";
import { Button } from "@raceiq/client-ui/button";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { useGameRoute } from "@raceiq/client-platform/stores/game";
import { patchLapNotes } from "./rpc";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { getLocale } from "@raceiq/client-platform/runtime";
import { LapPaceBars } from "./LapPaceBars";
import { NoteCell } from "./NoteCell";
import { RecordGap } from "./RecordGap";
import { SessionProcessingStatus } from "./SessionCaptureSplitStatus";
import type { LapTableControls } from "./SessionLapPanel";
import { SessionLapTable } from "./SessionLapTable";
import { SessionType } from "./SessionType";
import { useCountLabels } from "./useCountLabels";
import type { CardSelection } from "./useSelectedItem";

/** One AC EVO free-roam run: a lap of a free-roam visit, listed on its own. */
type SessionRunProps = {
  session: SessionMeta;
  lap: LapMeta;
  names: SessionNames;
  records: ReadonlyMap<string, number>;
  lapTable: LapTableControls;
};

function useRunRoutePath({ session, lap }: Pick<SessionRunProps, "session" | "lap">): string | null {
  const gameRoute = useGameRoute();
  const run = lap.freeRoamRun;
  return run ? `${gameRoute}/tracks/${encodeURIComponent(session.trackId)}/${run.kind}/${encodeURIComponent(run.routeId)}` : null;
}

/** The run's time when it counts, and the record of its route. */
export function runBest({ session, lap, records }: Pick<SessionRunProps, "session" | "lap" | "records">) {
  const key = lapRecordKey(lap, session);
  return {
    best: lap.isValid && lap.lapTime > 0 ? lap.lapTime : null,
    record: key === undefined ? undefined : records.get(key),
  };
}

function useRun({ session, lap, records }: SessionRunProps) {
  const [isOpenRequested, setIsOpenRequested] = useState(false);
  const { state } = lap.processing;
  const isBlocked = state !== "ready";
  return {
    isBlocked,
    isBusy: state === "queued" || state === "processing",
    isOpen: isOpenRequested && !isBlocked,
    toggle: () => { if (!isBlocked) setIsOpenRequested((open) => !open); },
    ...runBest({ session, lap, records }),
  };
}

/** The run's route, linked to its page on the Tracks catalogue. */
export function RunRoute(props: Pick<SessionRunProps, "session" | "lap">) {
  const path = useRunRoutePath(props);
  if (!path) return m.sessions_run_no_route();
  return <Link to={path as never} className="hover:text-app-accent hover:underline" onClick={(event) => event.stopPropagation()}>{props.lap.freeRoamRun!.routeName}</Link>;
}

export function RunOutline({ session, lap }: Pick<SessionRunProps, "session" | "lap">) {
  return session.trackId && <SessionTrackOutline trackId={session.trackId} routeId={lap.freeRoamRun?.routeId} className="ses-trk" />;
}

export function RunInvalid({ lap }: { lap: LapMeta }) {
  return !lap.isValid && <small title={lap.invalidReason}>{m.sessions_lap_invalid()}</small>;
}

export function RunType({ session, lap }: { session: SessionMeta; lap: LapMeta }) {
  const kind = lap.freeRoamRun?.kind;
  const label = kind === "time-attack" ? m.sessions_activity_time_attack() : kind === "sprint-race" ? m.sessions_activity_sprint_race() : undefined;
  return <SessionType type={rowType({ kind: "run", session, lap })} label={label} />;
}

function RunFavorite({ lap }: { lap: LapMeta }) {
  return <span className="ses-star"><FavoriteToggleButton target="lap" id={lap.id} isFavorite={Boolean(lap.isFavorite)} /></span>;
}

/** A run is one lap, so it opens in replay where a session opens its analysis. */
function RunReplayButton({ lap }: { lap: LapMeta }) {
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
  const label = `${m.sessions_event_select()} ${lap.freeRoamRun?.routeName ?? sessionTrackName(session, names)}`;
  return <input type="checkbox" aria-label={label} checked={lapTable.selectedLaps.has(lap.id)} onClick={(event) => event.stopPropagation()} onChange={() => lapTable.toggleLapSelection(lap.id)} />;
}

function RunLaps({ session, lap, lapTable, best }: Pick<SessionRunProps, "session" | "lap" | "lapTable"> & { best: number | null }) {
  return <div className="min-w-0"><SessionLapTable session={{ ...session, bestLapTime: best ?? undefined }} laps={[lap]} {...lapTable} /></div>;
}

function RunNotes({ lap }: { lap: LapMeta }) {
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

/** The run's lap and notes: under its card, or in the selected run beside the list. */
export function RunPanel({ id, lap, ...laps }: ComponentProps<typeof RunLaps> & { id?: string }) {
  return (
    <div id={id} data-session-panel className="ses-panel">
      <RunLaps lap={lap} {...laps} />
      <div className="ses-panel-note"><RunNotes lap={lap} /></div>
    </div>
  );
}

type SessionRunCardProps = SessionRunProps & { /** The selected run shows its lap beside the list, so the card has nothing to open. */ isSplit: boolean };

/** A run as an event card, laid out like a session event with one stage. */
export function SessionRunCard({ selection, ...props }: SessionRunCardProps & { selection: CardSelection }) {
  const { session, lap, names } = props;
  const headingId = useId();
  const startedAt = parseUtcTimestamp(lap.createdAt);
  return (
    <article aria-labelledby={headingId} data-session-run={lap.id} className="ses-ev rounded-app-card bg-app-card" {...selection}>
      <div className="ses-ev-trk"><RunOutline session={session} lap={lap} /></div>
      <div>
        <h2 id={headingId}><RunRoute session={session} lap={lap} /></h2>
        <p>{sessionTrackName(session, names)}</p>
        <p className="ses-dim">{formatDay(startedAt, getLocale(), "short")}, {formatTime(startedAt, getLocale())}, {sessionCarName(session, names)}</p>
      </div>
      <div className="ses-ev-stages"><RunStage {...props} /></div>
    </article>
  );
}

function RunStage(props: SessionRunCardProps) {
  const { session, lap, lapTable, isSplit } = props;
  const counts = useCountLabels();
  const panelId = useId();
  const { isBlocked, isBusy, isOpen: isOpenRequested, toggle, best, record } = useRun(props);
  const isOpen = isOpenRequested && !isSplit;
  return (
    <>
      <div className="ses-stages">
        {/* oxlint-disable-next-line a11y/noStaticElementInteractions, a11y/useKeyWithClickEvents: the lap-count button is the keyboard control */}
        <div className="ses-stage" data-free-roam-run={lap.freeRoamRun?.kind ?? "none"} data-state={isOpen ? "open" : "closed"} data-blocked={isBlocked ? "" : undefined} aria-busy={isBusy || undefined} onClick={isSplit ? undefined : toggle}>
          <div className="ses-head">
            <div className="ses-line"><RunType session={session} lap={lap} /></div>
            {!isBlocked && (
              <>
                <span className={`ses-time ${best !== null && best === record ? "ses-best" : ""}`}><DotNumber value={formatLapTime(lap.lapTime)} /></span>
                <span className="ses-sub"><RunInvalid lap={lap} />{best && <RecordGap best={best} record={record} />}</span>
              </>
            )}
            <SessionProcessingStatus processing={lap.processing} onRefresh={lapTable.refreshProcessingStatus} />
          </div>
          {!isBlocked && <LapPaceBars laps={[lap]} best={best} selectedLaps={lapTable.selectedLaps} />}
          <div className="ses-line ses-foot">
            <div>
              <RunSelect {...props} />
              {!isSplit && <button type="button" className="ses-link" disabled={isBlocked} aria-expanded={isOpen} aria-controls={isOpen ? panelId : undefined} onClick={(event) => { event.stopPropagation(); toggle(); }}>{isOpen ? m.sessions_hide_laps() : counts.laps(1)}</button>}
            </div>
            <div><RunFavorite lap={lap} /><RunReplayButton lap={lap} /></div>
          </div>
        </div>
      </div>
      {isOpen && <RunPanel id={panelId} session={session} lap={lap} lapTable={lapTable} best={best} />}
    </>
  );
}
