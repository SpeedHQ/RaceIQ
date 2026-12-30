import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { SingleReplaySession } from "@raceiq/lap-replay/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import type { OpponentLapCatalog, OpponentLapSummary, ReplayOpponentMetadata, SpectateSegment } from "@raceiq/lap-replay-contracts";
import { useSessionLaps } from "@raceiq/client-platform/hooks/laps";
import { useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { useOpponentLapCatalog, useOpponentLapSemanticTelemetry, OpponentQueryError } from "@raceiq/client-platform/hooks/opponents";
import { useCarName } from "@raceiq/client-platform/hooks/catalog-queries";
import { useTrackOutline, useTrackSectors } from "@raceiq/client-platform/hooks/track-queries";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { OpponentLapSelector } from "@/components/comparison/ComparisonSelectors";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

type LapsQuery = ReturnType<typeof useSessionLaps>;
type CatalogQuery = ReturnType<typeof useOpponentLapCatalog>;
type ReplayQuery = ReturnType<typeof useOpponentLapSemanticTelemetry>;
type ReplayReference = ReplayOpponentMetadata["reference"];
interface ReplayStatus {
  state: string;
  message: string;
  refresh?: () => void;
}

export function OpponentLapReplay({ anchor, opponentLapId, sourceRevision }: { anchor: LapMeta | undefined; opponentLapId: string; sourceRevision: string }) {
  const navigate = useNavigate();
  const gameId = useGameId();
  const sessionsQuery = useSessions({ allGames: true });
  const [targetSessionId, setTargetSessionId] = useState<number | null>(null);
  const targetLapsQuery = useSessionLaps(targetSessionId);
  const switching = isOtherSession(targetSessionId, anchor);
  const activeAnchor = switching ? firstReadyLap(targetLapsQuery.data) : anchor;
  const playerLapsQuery = useSessionLaps(activeAnchor?.sessionId ?? null);
  const playerCarName = useCarName(activeAnchor?.carId).data;
  const playerLapId = readyLmuLapId(gameId, activeAnchor);
  const catalogQuery = useOpponentLapCatalog(playerLapId);
  const catalog = catalogQuery.data;
  const summary = findOpponentLap(catalog, opponentLapId);
  const reference = replayReference(playerLapId, catalogQuery, summary, sourceRevision);
  const replayQuery = useOpponentLapSemanticTelemetry(reference);
  const error = catalogQuery.error ?? replayQuery.error;
  const metadata = replayMetadata(reference, summary, activeAnchor);
  const track = useReplayTrack(activeAnchor);
  const selector = <ReplayLapSelector key={`${activeAnchor?.id ?? "none"}:${sourceRevision}:${opponentLapId}`} navigate={navigate} activeAnchor={activeAnchor} catalog={catalog} opponentLapId={opponentLapId}
    playerLaps={playerLapsQuery.data} playerCarName={playerCarName}
    sessions={sessionsQuery.data} targetSessionId={targetSessionId} onSavedSessionChange={setTargetSessionId} />;
  useEffect(() => {
    if (!switching || !activeAnchor || !catalog || catalogQuery.isFetching || catalog.indexState !== "ready") return;
    const playable = catalog.laps.find((lap) => lap.mode === "telemetry");
    if (!playable) return;
    void navigate({ to: `/lmu/sessions/${activeAnchor.sessionId}/replay/${activeAnchor.id}` as never,
      search: ((previous: Record<string, unknown>) => ({ ...previous, opponentLap: playable.opponentLapId, opponentRevision: catalog.sourceRevision })) as never,
      resetScroll: false });
    setTargetSessionId(null);
  }, [switching, activeAnchor, catalog, catalogQuery.isFetching, navigate]);
  const status = replayStatus({ gameId, switching, targetLapsQuery, activeAnchor, catalogQuery, error, summary, metadata, sourceRevision, replayQuery });
  if (status) return <>{selector}<State state={status.state} refresh={status.refresh}>{status.message}</State></>;
  return <section data-testid="opponent-lap-replay" data-opponent-state="ready" data-opponent-lap-id={opponentLapId} className="flex h-full min-h-0 flex-1 flex-col gap-2 p-3">
    <header className="flex flex-wrap items-center justify-start gap-3 border-b border-app-border pb-3 text-sm text-app-text-secondary">
      <Button variant="app-ghost" size="app-sm" onClick={() => { void navigate({ to: "/lmu/sessions" as never, search: {} as never, state: { opponentReplayReturnSessionId: activeAnchor!.sessionId } as never, resetScroll: false }); }}>
        {m.label_sessions()}
      </Button>
      {selector}
    </header>
    <SingleReplaySession gameId="lmu" lap={metadata!} replay={replayQuery.data!} {...track} ai={() => null} aiOpen={false} onAiOpenChange={() => undefined} panelHeaderTarget={null} />
  </section>;
}

const EMPTY_CATALOG: Pick<OpponentLapCatalog, "laps" | "sessions"> = { laps: [], sessions: [] };

function ReplayLapSelector({ navigate, activeAnchor, catalog, opponentLapId, playerLaps, playerCarName, sessions, targetSessionId, onSavedSessionChange }: {
  navigate: ReturnType<typeof useNavigate>;
  activeAnchor: LapMeta | undefined;
  catalog: OpponentLapCatalog | undefined;
  opponentLapId: string;
  playerLaps: LapMeta[] | undefined;
  playerCarName: string | undefined;
  sessions: SessionMeta[] | undefined;
  targetSessionId: number | null;
  onSavedSessionChange: (id: number) => void;
}) {
  const savedSessions = (sessions ?? []).filter((session) => session.gameId === "lmu");
  const { laps, sessions: recordedSessions } = catalog ?? EMPTY_CATALOG;
  return <OpponentLapSelector laps={laps} sessions={recordedSessions} value={opponentLapId} selectImmediately
    playerLaps={playerLaps} selectedPlayerLapId={activeAnchor?.id}
    playerCarName={playerCarName || activeAnchor?.carId}
    savedSessions={savedSessions} selectedSavedSessionId={targetSessionId ?? activeAnchor?.sessionId}
    onSavedSessionChange={onSavedSessionChange}
    onChange={(id) => {
      if (!activeAnchor || !catalog) return;
      void navigate({ search: ((previous: Record<string, unknown>) => ({ ...previous, opponentLap: id ?? undefined, opponentRevision: id ? catalog.sourceRevision : undefined })) as never, replace: true, resetScroll: false });
    }}
    onPlayerLapChange={(id) => {
      if (!activeAnchor) return;
      void navigate({ to: `/lmu/sessions/${activeAnchor.sessionId}/replay/${id}` as never, search: {} as never, resetScroll: false });
    }} />;
}

const firstReadyLap = (laps: LapMeta[] | undefined) =>
  laps?.filter((lap) => lap.processing.state === "ready").sort((a, b) => a.lapNumber - b.lapNumber)[0];

const isOtherSession = (sessionId: number | null, anchor: LapMeta | undefined) => sessionId != null && sessionId !== anchor?.sessionId;

const readyLmuLapId = (gameId: GameId | null, lap: LapMeta | undefined) =>
  gameId === "lmu" && lap?.processing.state === "ready" ? lap.id : null;

const findOpponentLap = (catalog: OpponentLapCatalog | undefined, opponentLapId: string) =>
  catalog?.laps.find((lap) => lap.opponentLapId === opponentLapId);

function replayReference(playerLapId: number | null, catalogQuery: CatalogQuery, summary: OpponentLapSummary | undefined, sourceRevision: string): ReplayReference | null {
  if (playerLapId == null || catalogQuery.isFetching) return null;
  if (catalogQuery.data?.indexState !== "ready" || catalogQuery.data.sourceRevision !== sourceRevision) return null;
  if (summary?.mode !== "telemetry") return null;
  return { kind: "opponent", playerLapId, opponentLapId: summary.opponentLapId, sourceRevision };
}

function replayMetadata(reference: ReplayReference | null, summary: OpponentLapSummary | undefined, anchor: LapMeta | undefined): ReplayOpponentMetadata | null {
  if (!reference || !summary || !anchor?.trackId) return null;
  const sectorTimes = completeSectorTimes(summary);
  return {
    kind: "opponent",
    id: summary.opponentLapId,
    reference,
    trackId: anchor.trackId,
    lapNumber: summary.lapNumber,
    lapTime: summary.lapTime.state === "ok" && typeof summary.lapTime.value === "number" ? summary.lapTime.value : null,
    ...(sectorTimes ? { sectorTimes } : {}),
  };
}

function completeSectorTimes({ sectors }: OpponentLapSummary): number[] | undefined {
  const times: number[] = [];
  for (const { duration } of sectors) {
    if (duration.state !== "ok" || typeof duration.value !== "number") return undefined;
    times.push(duration.value);
  }
  return times;
}

function useReplayTrack(anchor: LapMeta | undefined) {
  const trackId = anchor?.trackId ?? undefined;
  const { data: outlineData } = useTrackOutline(trackId);
  const { data: sectorData } = useTrackSectors(trackId);
  return {
    outline: Array.isArray(outlineData) ? outlineData : outlineData?.points ?? null,
    segments: getSpectateSegments(sectorData),
    trackLengthM: getTrackLength(sectorData),
  };
}

/** The first thing that keeps the replay from being shown, or null when it is ready. */
function replayStatus({ gameId, switching, targetLapsQuery, activeAnchor, catalogQuery, error, summary, metadata, sourceRevision, replayQuery }: {
  gameId: GameId | null;
  switching: boolean;
  targetLapsQuery: LapsQuery;
  activeAnchor: LapMeta | undefined;
  catalogQuery: CatalogQuery;
  error: Error | null;
  summary: OpponentLapSummary | undefined;
  metadata: ReplayOpponentMetadata | null;
  sourceRevision: string;
  replayQuery: ReplayQuery;
}): ReplayStatus | null {
  if (gameId !== "lmu") return { state: "unavailable", message: m.analyse_unavailable() };
  return (switching ? switchStatus(targetLapsQuery) : null)
    ?? anchorStatus(activeAnchor, catalogQuery)
    ?? errorStatus(error, catalogQuery)
    ?? catalogStatus(catalogQuery)
    ?? lapStatus(catalogQuery.data, summary, metadata, sourceRevision)
    ?? telemetryStatus(replayQuery);
}

function switchStatus(targetLapsQuery: LapsQuery): ReplayStatus | null {
  if (targetLapsQuery.error) return { state: "unavailable", message: m.analyse_unavailable(), refresh: () => { void targetLapsQuery.refetch(); } };
  if (targetLapsQuery.isLoading || !targetLapsQuery.data) return { state: "loading", message: m.compare_loading() };
  return null;
}

function anchorStatus(activeAnchor: LapMeta | undefined, catalogQuery: CatalogQuery): ReplayStatus | null {
  if (!activeAnchor) return { state: "missing", message: m.analyse_unavailable() };
  if (!catalogQuery.data && catalogQuery.isFetching) return { state: "loading", message: m.compare_loading() };
  return null;
}

const OPPONENT_ERROR_STATES: Record<string, string | undefined> = {
  OPPONENT_DATA_REMOVED: "removed",
  SOURCE_CHANGED: "source-changed",
  OPPONENT_LAP_NOT_FOUND: "missing",
  OPPONENT_INDEX_FAILED: "failed",
};

function errorStatus(error: Error | null, catalogQuery: CatalogQuery): ReplayStatus | null {
  const refresh = () => { void catalogQuery.refetch(); };
  if (error instanceof OpponentQueryError) {
    const state = OPPONENT_ERROR_STATES[error.code ?? ""] ?? "unavailable";
    if (state === "removed") return { state, message: m.compare_opponent_removed() };
    if (state === "failed") return { state, message: m.compare_opponent_index_failed(), refresh };
    return { state, message: m.analyse_unavailable() };
  }
  return catalogQuery.error ? { state: "unavailable", message: m.sessions_opponents_unavailable(), refresh } : null;
}

function catalogStatus(catalogQuery: CatalogQuery): ReplayStatus | null {
  if (catalogQuery.isFetching) return { state: "loading", message: m.sessions_opponents_loading() };
  const catalog = catalogQuery.data;
  if (!catalog) return { state: "loading", message: m.compare_loading() };
  return opponentDataStatus(catalog) ?? indexStatus(catalog.indexState, () => { void catalogQuery.refetch(); });
}

function opponentDataStatus({ opponentRetention, opponentAvailability }: OpponentLapCatalog): ReplayStatus | null {
  if (opponentRetention === "removed") return { state: "removed", message: m.compare_opponent_removed() };
  if (opponentRetention === "not-recorded") return { state: "not-recorded", message: m.compare_opponent_not_recorded() };
  if (opponentAvailability === "missing") return { state: "missing", message: m.lmu_state_missing() };
  if (opponentAvailability === "corrupt") return { state: "corrupt", message: m.storage_opponents_skip_invalid_source() };
  return null;
}

function indexStatus(state: OpponentLapCatalog["indexState"], refresh: () => void): ReplayStatus | null {
  switch (state) {
    case "ready": return null;
    case "failed": return { state, message: m.compare_opponent_index_failed(), refresh };
    case "not-required": return { state, message: m.sessions_opponents_unavailable() };
    case "waiting-finalization": return { state, message: m.compare_opponent_index_waiting() };
    case "queued": return { state, message: m.compare_opponent_index_queued() };
    case "building": return { state, message: m.compare_opponent_index_building() };
    default: return { state: state ?? "loading", message: m.compare_loading() };
  }
}

function lapStatus(catalog: OpponentLapCatalog | undefined, summary: OpponentLapSummary | undefined, metadata: ReplayOpponentMetadata | null, sourceRevision: string): ReplayStatus | null {
  if (catalog?.sourceRevision !== sourceRevision) return { state: "source-changed", message: m.analyse_unavailable() };
  if (summary?.mode !== "telemetry") return { state: "missing", message: m.analyse_unavailable() };
  if (!metadata) return { state: "unavailable", message: m.analyse_unavailable() };
  return null;
}

function telemetryStatus(replayQuery: ReplayQuery): ReplayStatus | null {
  if (replayQuery.isFetching && !replayQuery.data) return { state: "loading", message: m.analyse_loading_telemetry() };
  if (replayQuery.error) return { state: "unavailable", message: m.analyse_unavailable(), refresh: () => { void replayQuery.refetch(); } };
  if (!replayQuery.data || replayQuery.data.envelopes.length === 0) return { state: "empty", message: m.analyse_no_telemetry_data() };
  return null;
}

function State({ state, children, refresh }: { state: string; children: string; refresh?: () => void }) {
  return <div role={state === "failed" ? "alert" : "status"} data-opponent-state={state} className="flex flex-wrap items-center gap-2 p-4 text-app-text-secondary">
    <span>{children}</span>{refresh && <Button type="button" variant="app-outline" size="app-sm" onClick={refresh}>{m.recording_processing_refresh()}</Button>}
  </div>;
}
function getTrackLength(data: unknown): number | undefined {
  return typeof data === "object" && data !== null && "totalDist" in data &&
    typeof data.totalDist === "number" && Number.isFinite(data.totalDist) && data.totalDist > 0 ? data.totalDist : undefined;
}
function getSpectateSegments(data: unknown): SpectateSegment[] {
  if (typeof data !== "object" || data === null || !("segments" in data) || !Array.isArray(data.segments)) return [];
  return data.segments.filter((segment): segment is SpectateSegment =>
    typeof segment === "object" && segment !== null &&
    "name" in segment && typeof segment.name === "string" &&
    "type" in segment && typeof segment.type === "string" &&
    "startFrac" in segment && typeof segment.startFrac === "number" && Number.isFinite(segment.startFrac) &&
    "endFrac" in segment && typeof segment.endFrac === "number" && Number.isFinite(segment.endFrac));
}
