import type { DashboardRecentSession } from "@raceiq/shared/racing/sessions/dashboard";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import { ProcessingStatus } from "@/components/ProcessingStatus";
import { Card } from "@/components/ui/card";
import { EmptyStateOverlay } from "@/components/ui/empty-state-overlay";
import { Skeleton } from "@/components/ui/skeleton";
import { formatLapTime } from "@/components/LiveTelemetry";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { m } from "@/paraglide/messages";
import { getLocale } from "@/paraglide/runtime";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { SessionTypeBadge } from "@/components/SessionTypeBadge";

function formatTimeAgo(date: Date): string {
  const sec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (sec < 60) return m.home_just_now();
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${m.home_minutes_ago()}`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ${m.home_hours_ago()}`;
  if (sec < 604800) return `${Math.floor(sec / 86400)}d ${m.home_days_ago()}`;
  return date.toLocaleDateString(getLocale());
}

const GAME_BRAND_LABELS: Record<string, string> = {
  "f1-2025": "F1",
  acc: "ACC",
  "ac-evo": "ACE",
  iracing: "iR",
  lmu: "LMU",
  ams2: "AMS2",
};

function runTypeLabel(runKind: string | undefined): string | undefined {
  if (runKind === "time-attack") return m.sessions_activity_time_attack();
  if (runKind === "sprint-race") return m.sessions_activity_sprint_race();
  return undefined;
}

function stateRole(error: boolean, loading: boolean): "alert" | "status" | undefined {
  if (error) return "alert";
  return loading ? "status" : undefined;
}

function BestLapCell({ session }: { session: DashboardRecentSession }) {
  if (session.run) {
    const { isValid, lapTime } = session.run;
    return <span className={isValid ? undefined : "text-app-text-muted line-through"} title={isValid ? undefined : m.review_invalid_lap()}>{formatLapTime(lapTime)}</span>;
  }
  return <>{session.bestLapSeconds != null ? formatLapTime(session.bestLapSeconds) : "—"}</>;
}

function PlaceholderRows({ columns, message, loading, error }: { columns: number; message: string; loading: boolean; error: boolean }) {
  return (
    <>
      {Array.from({ length: 8 }, (_, row) => (
        <TableRow key={row} aria-hidden="true">
          {Array.from({ length: columns }, (_, column) => (
            <TableCell key={column} className="text-app-text-muted">
              {row === 0 && column === 0 ? <span className="sr-only" role={stateRole(error, loading)}>{message}</span> : <Skeleton loading={loading}>—</Skeleton>}
            </TableCell>
          ))}
        </TableRow>
      ))}
    </>
  );
}

interface OpeningState {
  loading: boolean;
  ready: boolean;
  pending: boolean;
}

function openingState(processing: ProcessingMetadata | undefined, processingLoading: boolean): OpeningState {
  const loading = processingLoading || processing == null;
  return {
    loading,
    ready: !loading && processing?.state === "ready",
    pending: loading || processing?.state === "queued" || processing?.state === "processing",
  };
}

function TrackCell({
  session,
  track,
  processing,
  opening,
  onAnalyseSession,
  onRefreshProcessing,
}: {
  session: DashboardRecentSession;
  track: string;
  processing: ProcessingMetadata | undefined;
  opening: OpeningState;
  onAnalyseSession: (session: DashboardRecentSession) => void;
  onRefreshProcessing: () => void;
}) {
  return (
    <TableCell className="text-app-text" title={track}>
      <div className="flex flex-col items-start">
        <button
          type="button"
          disabled={!opening.ready}
          aria-busy={opening.pending}
          className="cursor-pointer text-left focus-visible:outline-2 focus-visible:outline-app-text disabled:cursor-default"
          aria-label={`${session.run ? m.sessions_replay_lap() : m.sessions_analyse_session()}: ${track || "—"}, ${parseUtcTimestamp(session.createdAt).toLocaleDateString(getLocale())}`}
          onClick={(event) => {
            event.stopPropagation();
            if (opening.ready) onAnalyseSession(session);
          }}
        >
          {track || "—"}
        </button>
        <ProcessingStatus processing={processing} loading={opening.loading} onRefresh={onRefreshProcessing} className="mt-1" />
      </div>
    </TableCell>
  );
}

function SessionRow({
  session,
  showGame,
  processing,
  processingLoading,
  onAnalyseSession,
  onRefreshProcessing,
}: {
  session: DashboardRecentSession;
  showGame: boolean;
  processing: ProcessingMetadata | undefined;
  processingLoading: boolean;
  onAnalyseSession: (session: DashboardRecentSession) => void;
  onRefreshProcessing: () => void;
}) {
  // A free-roam run shows its route over the map, and its activity as its type.
  const track = session.run?.routeName ?? session.track.name ?? "—";
  const car = session.car.name ?? "—";
  const runKind = session.run?.kind;
  const opening = openingState(processing, processingLoading);
  return (
    <TableRow key={session.run ? `run-${session.run.lapId}` : session.id} data-free-roam-run={runKind} className={opening.ready ? "cursor-pointer" : "cursor-default"} onClick={opening.ready ? () => onAnalyseSession(session) : undefined} aria-busy={opening.pending} aria-disabled={!opening.ready}>
      {showGame && (
        <TableCell>
          <Badge variant="game-brand" size="compact" data-game-brand={session.gameId}>
            {GAME_BRAND_LABELS[session.gameId] ?? "FM"}
          </Badge>
        </TableCell>
      )}
      <TrackCell session={session} track={track} processing={processing} opening={opening} onAnalyseSession={onAnalyseSession} onRefreshProcessing={onRefreshProcessing} />
      <TableCell className="text-app-text" title={car}>{car || "—"}</TableCell>
      <TableCell className="text-app-text"><SessionTypeBadge type={runKind ?? session.sessionType} label={runTypeLabel(runKind)} /></TableCell>
      <TableCell className="text-right tabular-nums text-app-text">{session.lapCount ?? 0}</TableCell>
      <TableCell className="text-right tabular-nums font-medium text-app-text">
        <BestLapCell session={session} />
      </TableCell>
      <TableCell className="text-right tabular-nums text-app-text">{formatTimeAgo(parseUtcTimestamp(session.createdAt))}</TableCell>
    </TableRow>
  );
}

function sessionsStateMessage(error: boolean, loading: boolean, empty: boolean): string | null {
  if (error) return m.common_error();
  if (loading) return m.common_loading();
  return empty ? m.home_no_sessions() : null;
}

export function RecentSessionsTable({
  sessions,
  gameId,
  onAnalyseSession,
  loading = false,
  error = false,
  processingById,
  processingLoading,
  onRefreshProcessing,
}: {
  sessions: DashboardRecentSession[];
  gameId: string | null;
  onAnalyseSession: (session: DashboardRecentSession) => void;
  loading?: boolean;
  error?: boolean;
  processingById: ReadonlyMap<number, ProcessingMetadata>;
  processingLoading: boolean;
  onRefreshProcessing: () => void;
}) {
  const stateMessage = sessionsStateMessage(error, loading, sessions.length === 0);
  return (
    <Card className="relative flex h-[440px] min-h-0 flex-col gap-2 overflow-hidden p-3" aria-busy={loading || processingLoading}>
      <h2 className="shrink-0 text-app-heading font-semibold text-app-text/90">{m.home_recent_sessions()}</h2>
      <div className="relative min-h-0 flex-1 overflow-auto">
    <Table containerClassName="rounded-none border-0">
      <TableHeader>
        <TableRow>
          {!gameId && <TableHead className="bg-transparent">{m.home_col_game()}</TableHead>}
          <TableHead className="bg-transparent">{m.label_track()}</TableHead>
          <TableHead className="bg-transparent">{m.label_car()}</TableHead>
          <TableHead className="bg-transparent">{m.label_type()}</TableHead>
          <TableHead className="bg-transparent">{m.label_laps()}</TableHead>
          <TableHead className="bg-transparent">{m.sessions_col_best_lap()}</TableHead>
          <TableHead className="bg-transparent text-right">{m.home_col_when()}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {stateMessage ? (
          <PlaceholderRows columns={gameId ? 6 : 7} message={stateMessage} loading={loading} error={error} />
        ) : (
          sessions.map((session) => (
            <SessionRow
              key={session.run ? `run-${session.run.lapId}` : session.id}
              session={session}
              showGame={!gameId}
              processing={processingById.get(session.id)}
              processingLoading={processingLoading}
              onAnalyseSession={onAnalyseSession}
              onRefreshProcessing={onRefreshProcessing}
            />
          ))
        )}
      </TableBody>
      </Table>
      {!loading && !error && sessions.length === 0 && <EmptyStateOverlay />}
      </div>
    </Card>
  );
}
