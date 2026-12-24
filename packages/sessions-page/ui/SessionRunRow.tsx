import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { SessionNames } from "../contracts";
import { rowType, sessionCarName, sessionTrackName } from "./helpers";
import { formatDay, formatTime } from "./format";
import { useSessionsPageHost } from "./host";
import { NoteCell } from "./NoteCell";
import { SessionProcessingStatus } from "./SessionCaptureSplitStatus";
import { SessionType } from "./SessionType";

/** One AC EVO free-roam run: a lap of a free-roam visit, listed on its own. */
export type SessionRunRowProps = {
  session: SessionMeta;
  lap: LapMeta;
  names: SessionNames;
  selected: boolean;
  toggleLapSelection: (id: number) => void;
  refreshProcessingStatus: () => void;
  /** Rows outside a day group name their day. */
  showDay: boolean;
};

/** The run's route, linked to its page on the Tracks catalogue. */
function RunRoute({ session, lap }: Pick<SessionRunRowProps, "session" | "lap">) {
  const { m, useGameRoute } = useSessionsPageHost();
  const gameRoute = useGameRoute();
  const run = lap.freeRoamRun;
  if (!run) return m.sessions_run_no_route();
  return <Link to={`${gameRoute}/tracks/${encodeURIComponent(session.trackId)}/${run.kind}/${encodeURIComponent(run.routeId)}` as never} className="hover:text-app-accent hover:underline">{run.routeName}</Link>;
}

function RunTime({ lap }: { lap: LapMeta }) {
  const { m, formatLapTime } = useSessionsPageHost();
  return <><span className="ses-time">{formatLapTime(lap.lapTime)}</span>{!lap.isValid && <small title={lap.invalidReason}>{m.sessions_lap_invalid()}</small>}</>;
}

function RunType({ session, lap }: { session: SessionMeta; lap: LapMeta }) {
  const { m } = useSessionsPageHost();
  const kind = lap.freeRoamRun?.kind;
  const label = kind === "time-attack" ? m.sessions_activity_time_attack() : kind === "sprint-race" ? m.sessions_activity_sprint_race() : undefined;
  return <SessionType type={rowType({ kind: "run", session, lap })} label={label} />;
}

function RunActions({ lap }: { lap: LapMeta }) {
  const { m, Button, FavoriteToggleButton, useGameRoute } = useSessionsPageHost();
  const gameRoute = useGameRoute();
  const navigate = useNavigate();
  return (
    <div className="ses-act">
      <span className="ses-star"><FavoriteToggleButton target="lap" id={lap.id} isFavorite={Boolean(lap.isFavorite)} /></span>
      <Button
        className="ses-btn"
        disabled={lap.telemetryAvailable === false || lap.processing.state !== "ready"}
        title={lap.telemetryAvailable === false ? m.sessions_raw_telemetry_removed() : undefined}
        onClick={() => void navigate({ to: `${gameRoute}/sessions/${lap.sessionId}/replay/${lap.id}` as never })}
      >
        {m.sessions_replay_lap()}
      </Button>
    </div>
  );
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

/** A run as a list row, in the session columns: it has no laps to expand. */
export function SessionRunRow({ session, lap, names, selected, toggleLapSelection, refreshProcessingStatus, showDay }: SessionRunRowProps) {
  const { m, TrackOutline, getLocale } = useSessionsPageHost();
  const startedAt = parseUtcTimestamp(lap.createdAt);
  return (
    <article className="ses-item">
      <div className="ses-row" data-session-row={session.id} data-free-roam-run={lap.freeRoamRun?.kind ?? "none"} aria-busy={lap.processing.state === "queued" || lap.processing.state === "processing" || undefined}>
        <input type="checkbox" aria-label={m.label_lap()} checked={selected} onChange={() => toggleLapSelection(lap.id)} />
        <div>{session.trackId && <TrackOutline trackId={session.trackId} className="ses-trk" />}</div>
        <div>
          <h3><RunRoute session={session} lap={lap} /></h3>
          <small>{showDay && `${formatDay(startedAt, getLocale(), "short")} `}{formatTime(startedAt, getLocale())}, {sessionTrackName(session, names)}, {sessionCarName(session, names)}</small>
        </div>
        <div className="ses-ty"><RunType session={session} lap={lap} /></div>
        <div className="ses-sp" />
        <div><RunTime lap={lap} /><SessionProcessingStatus processing={lap.processing} onRefresh={refreshProcessingStatus} /></div>
        <div className="ses-res" />
        <div className="ses-notes"><RunNotes lap={lap} /></div>
        <RunActions lap={lap} />
      </div>
    </article>
  );
}
