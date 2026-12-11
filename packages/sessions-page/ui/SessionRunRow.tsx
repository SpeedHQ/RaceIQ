import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { SessionNames } from "../contracts";
import { rowType, sessionCarName, sessionTrackName } from "./helpers";
import { useSessionsPageHost } from "./host";
import { NoteCell } from "./NoteCell";
import { SessionProcessingStatus } from "./SessionCaptureSplitStatus";

/** One AC EVO free-roam run: a lap of a free-roam visit, listed on its own. */
export type SessionRunRowProps = {
  session: SessionMeta;
  lap: LapMeta;
  names: SessionNames;
  selected: boolean;
  toggleLapSelection: (id: number) => void;
  refreshProcessingStatus: () => void;
};

/** The run's route, linked to its page on the Tracks catalogue, over the free-roam map it was driven on. */
function RunRoute({ session, lap, names }: Pick<SessionRunRowProps, "session" | "lap" | "names">) {
  const { m, useGameRoute } = useSessionsPageHost();
  const gameRoute = useGameRoute();
  const run = lap.freeRoamRun;
  return (
    <div className="min-w-0">
      {run ? (
        <Link
          to={`${gameRoute}/tracks/${encodeURIComponent(session.trackId)}/${run.kind}/${encodeURIComponent(run.routeId)}` as never}
          onClick={(event) => event.stopPropagation()}
          className="block truncate font-semibold text-app-text hover:text-app-accent hover:underline"
        >
          {run.routeName}
        </Link>
      ) : (
        <span className="block truncate text-app-text/90">{m.sessions_run_no_route()}</span>
      )}
      <span className="block truncate text-app-caption text-app-text/90">{sessionTrackName(session, names)}</span>
    </div>
  );
}

function RunTime({ lap }: { lap: LapMeta }) {
  const { formatLapTime } = useSessionsPageHost();
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <span className="font-mono tabular-nums text-app-text/90">{formatLapTime(lap.lapTime)}</span>
      {lap.isValid
        ? <span className="text-status-success text-sm">&#10003;</span>
        : <span className="text-status-danger text-sm" title={lap.invalidReason}>&#10007;</span>}
    </span>
  );
}

function RunTypeBadge({ session, lap }: { session: SessionMeta; lap: LapMeta }) {
  const { m, SessionTypeBadge } = useSessionsPageHost();
  const kind = lap.freeRoamRun?.kind;
  const label = kind === "time-attack" ? m.sessions_activity_time_attack() : kind === "sprint-race" ? m.sessions_activity_sprint_race() : undefined;
  return <SessionTypeBadge type={rowType({ kind: "run", session, lap })} label={label} />;
}

function RunActions({ lap }: { lap: LapMeta }) {
  const { m, Button, FavoriteToggleButton, useGameRoute } = useSessionsPageHost();
  const gameRoute = useGameRoute();
  const navigate = useNavigate();
  const isBlocked = lap.processing.state !== "ready";
  return (
    <>
      <FavoriteToggleButton target="lap" id={lap.id} isFavorite={Boolean(lap.isFavorite)} />
      <Button
        variant="app-primary"
        size="app-sm"
        disabled={lap.telemetryAvailable === false || isBlocked}
        title={lap.telemetryAvailable === false ? m.sessions_raw_telemetry_removed() : undefined}
        onClick={(event) => {
          event.stopPropagation();
          if (!isBlocked) void navigate({ to: `${gameRoute}/sessions/${lap.sessionId}/replay/${lap.id}` as never });
        }}
      >
        {m.sessions_replay_lap()}
      </Button>
    </>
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

function RunDate({ lap }: { lap: LapMeta }) {
  const { getLocale } = useSessionsPageHost();
  const createdAt = parseUtcTimestamp(lap.createdAt);
  return (
    <span>
      {createdAt.toLocaleDateString(getLocale())}{" "}
      <span className="text-app-text/90">{createdAt.toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" })}</span>
    </span>
  );
}

/** A run in the desktop Sessions table, in the session columns: it has no laps to expand. */
export function SessionRunTableRow({ session, lap, names, selected, toggleLapSelection, refreshProcessingStatus }: SessionRunRowProps) {
  const { m, TableCell, TableRow } = useSessionsPageHost();
  return (
    <TableRow aria-busy={lap.processing.state === "queued" || lap.processing.state === "processing" || undefined} data-free-roam-run={lap.freeRoamRun?.kind ?? "none"}>
      <TableCell className="text-center">
        <input type="checkbox" aria-label={m.label_lap()} checked={selected} onChange={() => toggleLapSelection(lap.id)} className="accent-app-accent w-4 h-4" />
      </TableCell>
      <TableCell className="whitespace-nowrap text-app-label">
        <div className="flex items-center gap-2">
          <RunDate lap={lap} />
          <RunActions lap={lap} />
        </div>
      </TableCell>
      <TableCell className="font-mono tabular-nums text-app-label">—</TableCell>
      <TableCell className="text-app-label"><RunTime lap={lap} /></TableCell>
      <TableCell className="text-app-label"><RunRoute session={session} lap={lap} names={names} /></TableCell>
      <TableCell className="text-app-label">{sessionCarName(session, names)}</TableCell>
      <TableCell className="text-app-label"><SessionProcessingStatus processing={lap.processing} onRefresh={refreshProcessingStatus} /></TableCell>
      <TableCell className="text-app-label"><RunTypeBadge session={session} lap={lap} /></TableCell>
      <TableCell><RunNotes lap={lap} /></TableCell>
    </TableRow>
  );
}

/** A run in the mobile Sessions list. */
export function SessionRunCard({ session, lap, names, selected, toggleLapSelection, refreshProcessingStatus }: SessionRunRowProps) {
  const { m } = useSessionsPageHost();
  return (
    <div data-free-roam-run={lap.freeRoamRun?.kind ?? "none"} className="flex min-w-0 items-start gap-3 overflow-hidden rounded-lg border border-app-border bg-app-surface p-3">
      <input type="checkbox" aria-label={m.label_lap()} checked={selected} onChange={() => toggleLapSelection(lap.id)} className="accent-app-accent w-5 h-5 mt-0.5 shrink-0" />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0 text-sm"><RunRoute session={session} lap={lap} names={names} /></div>
          <div className="flex shrink-0 items-center gap-2 text-app-compact text-app-text/90">
            <RunDate lap={lap} />
            <RunActions lap={lap} />
          </div>
        </div>
        <div className="mt-0.5 flex items-center gap-2 text-xs text-app-text/90">
          <span className="min-w-0 truncate">{sessionCarName(session, names)}</span>
          <RunTypeBadge session={session} lap={lap} />
        </div>
        <div className="mt-2 flex items-center gap-4 text-xs">
          <span className="text-app-text/90">{m.label_time()} <RunTime lap={lap} /></span>
          <SessionProcessingStatus processing={lap.processing} onRefresh={refreshProcessingStatus} />
        </div>
        <div className="mt-2"><RunNotes lap={lap} /></div>
      </div>
    </div>
  );
}
