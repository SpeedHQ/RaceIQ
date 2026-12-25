import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ProcessingMetadata, SessionRecap as SessionRecapDto } from "@raceiq/shared/racing/sessions/types";
import { indexProcessingById, useSessionRecapWithEvidence, useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { ProcessingStatus } from "./ProcessingStatus";
import { m } from "@raceiq/client-platform/messages";
import { useTrackOutline, useTrackSectorBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { NEUTRAL_SECTOR_COLOR, resolveSectorStarts, SECTOR_COLORS, sectorLabel, type TrackSectorBounds } from "./sector-status";
import { drawTrack } from "@raceiq/client-platform/canvas/draw-track";
import type { PitLine } from "@raceiq/shared/racing/tracks/track-info";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { getGameRoute, useGameId } from "@raceiq/client-platform/stores/game";
import { Button } from "@raceiq/client-ui/button";
import { getLocale } from "@raceiq/client-platform/runtime";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { buildRecapText } from "../lib/session-recap-text";

export type TrackOutlineData =
  | {
      points?: { x: number; z: number }[];
      labels?: { text: string; x: number; z: number }[];
      recorded?: boolean;
      source?: string;
      pitLines?: PitLine[];
    }
  | { x: number; z: number }[]
  | null;
function SectorTrackMap({
  sectors,
  sourceStarts,
  outlineData,
  bounds,
}: {
  sectors: NonNullable<SessionRecapDto["sectors"]>;
  sourceStarts: number[] | null;
  outlineData?: TrackOutlineData;
  bounds?: TrackSectorBounds;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const points = Array.isArray(outlineData) ? outlineData : outlineData?.points ?? null;
  const pitLines = Array.isArray(outlineData) ? null : (outlineData?.pitLines ?? null);
  const sectorColors = useMemo<string[]>(() => {
    const byIndex = new Map(sectors.map((s) => [s.index, s]));
    return sectors.map((_, index) => {
      const status = byIndex.get(index + 1)?.status;
      return status ? SECTOR_COLORS[status] : NEUTRAL_SECTOR_COLOR;
    });
  }, [sectors]);
  const sectorStarts = useMemo(
    () => resolveSectorStarts(sectors.length, sourceStarts, bounds),
    [sourceStarts, sectors.length, bounds],
  );
  const canDraw = !!points && points.length >= 3 && !!sectorStarts;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canDraw || !canvas || !points || !sectorStarts) return;
    let cancelled = false;
    const tryDraw = () => {
      if (cancelled) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) {
        requestAnimationFrame(tryDraw);
        return;
      }
      drawTrack(canvas, points, false, { sectorOverride: { starts: sectorStarts }, sectorColors, pitLines });
    };
    tryDraw();
    return () => {
      cancelled = true;
    };
  }, [canDraw, points, pitLines, sectorStarts, sectorColors]);
  return (
    <div className="@container">
      <div className="mb-1 text-app-caption uppercase tracking-wider text-app-text-muted">{m.recap_sectors()}</div>
      <div className="grid items-center gap-3 @md:grid-cols-[minmax(0,1fr)_minmax(180px,0.7fr)]">
        {canDraw && <canvas ref={canvasRef} className="h-[220px] w-full" aria-label={m.recap_sectors()} />}
        <div className="flex flex-col gap-1">
          {sectors.map((s) => (
            <div key={s.index} className="grid grid-cols-[auto_auto_minmax(0,1fr)] items-center gap-2 text-xs">
              <span className="flex items-center gap-1.5 whitespace-nowrap">
                <span className="inline-block size-2 shrink-0 rounded-full" style={{ backgroundColor: SECTOR_COLORS[s.status] }} />
                <span className="font-medium text-app-text-muted">S{s.index}</span>
              </span>
              <span className="whitespace-nowrap font-mono tabular-nums text-app-text/90">{s.bestLapSec.toFixed(3)}</span>
              <span className="whitespace-nowrap text-right text-app-caption text-app-text-dim">{sectorLabel(s.status)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Tile({ label, value, sub, color }: { label: string; value: string; sub?: string; color?: string }) {
  return (
    <div className="min-w-0 overflow-hidden rounded-lg bg-app-surface-alt/30 p-3">
      <div className="mb-1 min-h-7 break-normal text-app-caption uppercase leading-tight tracking-wider text-app-text-muted">{label}</div>
      <div className={`min-w-0 whitespace-nowrap text-xl font-mono font-black tabular-nums leading-none ${color ? "" : "text-app-text/90"}`} style={color ? { color } : undefined}>
        {value}
      </div>
      {sub && <div className="mt-1 text-app-compact leading-tight text-app-text-dim">{sub}</div>}
    </div>
  );
}
function formatDelta(sec: number): string {
  return `${sec >= 0 ? "-" : "+"}${Math.abs(sec).toFixed(3)}`;
}
function formatDistance(m: number): string {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}
function formatDuration(sec: number): string {
  const totalMin = Math.round(sec / 60);
  if (totalMin < 60) return `${totalMin}m`;
  const h = Math.floor(totalMin / 60);
  const min = totalMin % 60;
  return `${h}h ${min}m`;
}
function compactTrackPoints(outlineData: TrackOutlineData | undefined, padding: number): { points: { x: number; z: number }[]; viewBox: string } | null {
  const points = (Array.isArray(outlineData) ? outlineData : outlineData?.points ?? []).filter(
    (point) => Number.isFinite(point.x) && Number.isFinite(point.z),
  );
  if (points.length < 3) return null;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const point of points) {
    minX = Math.min(minX, point.x); maxX = Math.max(maxX, point.x);
    minZ = Math.min(minZ, point.z); maxZ = Math.max(maxZ, point.z);
  }
  if (maxX <= minX || maxZ <= minZ) return null;
  const pad = Math.max(maxX - minX, maxZ - minZ) * padding;
  return { points, viewBox: `${minX - pad} ${minZ - pad} ${maxX - minX + pad * 2} ${maxZ - minZ + pad * 2}` };
}

export function CompactTrackOutline({ outlineData, className = "h-12 w-16 shrink-0 text-app-text", padding = 0 }: { outlineData?: TrackOutlineData; className?: string; padding?: number }) {
  const track = compactTrackPoints(outlineData, padding);
  if (!track) return null;
  return (
    <svg aria-hidden="true" viewBox={track.viewBox} preserveAspectRatio="xMidYMid meet" className={`overflow-visible ${className}`}>
      <polyline points={track.points.map((point) => `${point.x},${point.z}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function Sparkline({ laps }: { laps: SessionRecapDto["sparkline"] }) {
  if (laps.length < 2) return null;
  const width = 240,
    height = 48,
    pad = 4;
  const times = laps.map((l) => l.lapTimeSec).filter((t) => t > 0);
  if (times.length === 0) return null;
  const min = Math.min(...times),
    max = Math.max(...times),
    range = max - min || 1;
  const stepX = (width - pad * 2) / Math.max(1, laps.length - 1);
  const points = laps.map((l, i) => {
    const x = pad + i * stepX;
    const t = l.lapTimeSec > 0 ? l.lapTimeSec : max;
    const y = pad + (1 - (t - min) / range) * (height - pad * 2);
    return { x, y, lap: l };
  });
  const path = points.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="h-12 w-full overflow-visible" role="img" aria-label={m.recap_pace()}>
      <title>{m.recap_pace()}</title>
      <path d={path} fill="none" stroke="currentColor" className="text-app-accent/50" strokeWidth={1.5} />
      {points.map((p) => (
        <circle key={p.lap.lapId} cx={p.x} cy={p.y} r={p.lap.isValid ? 2 : 2.5} className={p.lap.isValid ? "fill-app-accent" : "fill-status-danger"} />
      ))}
    </svg>
  );
}


interface SessionRecapViewProps {
  recap: SessionRecapDto;
  gameId: GameId;
  linkToAnalyse?: boolean;
  copied?: boolean;
  onCopy?: () => void;
  onAnalyse?: () => void;
  outlineData?: TrackOutlineData;
  bounds?: TrackSectorBounds;
  processing?: ProcessingMetadata;
  processingLoading?: boolean;
  onRefreshProcessing?: () => void;
}
function SessionRecapView({ recap, gameId, linkToAnalyse = false, copied = false, onCopy, onAnalyse, outlineData, bounds, processing, processingLoading = false, onRefreshProcessing }: SessionRecapViewProps) {
  const canRequestAnalyse = linkToAnalyse && gameId === recap.gameId && recap.bestLapId != null && onAnalyse != null;
  const canAnalyse = canRequestAnalyse && !processingLoading && processing?.state === "ready";
  return (
    <div aria-busy={processingLoading || processing == null || processing.state === "queued" || processing.state === "processing"} className="@container flex min-w-0 flex-col gap-4">
      <ProcessingStatus processing={processing} loading={processingLoading} onRefresh={onRefreshProcessing} className="relative z-10" />
      <div className="relative flex flex-col gap-3 @sm:flex-row @sm:items-start @sm:justify-between">
        <div className="min-w-0">
          <div className="break-words text-base font-bold text-app-text/90">{recap.carName} · {recap.trackName}</div>
          <div className="mt-0.5 text-xs text-app-text-muted">{parseUtcTimestamp(recap.createdAt).toLocaleString(getLocale())}</div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {canRequestAnalyse && (
            <Button variant="app-outline" size="app-sm" disabled={!canAnalyse} onClick={onAnalyse}>
              {m.recap_analyse_best_lap()}
            </Button>
          )}
          {onCopy && (
            <Button variant="app-outline" size="app-sm" onClick={onCopy}>
              {copied ? m.recap_copied() : m.recap_copy()}
            </Button>
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-4">
        <div className="grid min-w-0 grid-cols-2 gap-2 @lg:grid-cols-4">
          <Tile label={m.recap_laps()} value={`${recap.lapsValid}/${recap.lapsTotal}`} />
          {recap.bestLapSec != null && (
            <Tile
              label={m.recap_best_lap()}
              value={formatLapTime(recap.bestLapSec)}
              color="var(--lap-record)"
              sub={
                recap.personalBest?.isNew
                  ? recap.personalBest.previousBestSec != null
                    ? `${m.recap_new_pb()} · ${formatDelta(recap.personalBest.previousBestSec - recap.bestLapSec)}`
                    : `${m.recap_new_pb()} · ${m.recap_new_pb_first_ever()}`
                  : undefined
              }
            />
          )}
          <Tile label={m.recap_time_on_track()} value={formatDuration(recap.timeOnTrackSec)} />
          {recap.distanceM != null && <Tile label={m.recap_distance()} value={formatDistance(recap.distanceM)} />}
          {recap.improvementSec != null && <Tile label={m.recap_improvement()} value={`-${recap.improvementSec.toFixed(3)}s`} />}
          {recap.consistency != null && <Tile label={m.recap_consistency()} value={`${recap.consistency.rating}★`} sub={`σ ${recap.consistency.stdDevSec.toFixed(3)}s`} />}
          {recap.theoretical != null && (
            <Tile label={m.recap_theoretical_best()} value={formatLapTime(recap.theoretical.sumSec)} sub={`${recap.theoretical.deltaToBestSec.toFixed(1)}s ${m.recap_left_on_table()}`} />
          )}
        </div>
        {recap.sectors != null && <SectorTrackMap sectors={recap.sectors} sourceStarts={recap.sectorStarts} outlineData={outlineData} bounds={bounds} />}

        {recap.sparkline.length >= 2 && (
          <div>
            <div className="mb-1 text-app-caption uppercase tracking-wider text-app-text-muted">{m.recap_pace()}</div>
            <Sparkline laps={recap.sparkline} />
          </div>
        )}
      </div>
    </div>
  );
}

export function SessionRecap({ sessionId, gameId: gameIdProp, linkToAnalyse = false }: { sessionId: number; gameId?: GameId | null; linkToAnalyse?: boolean }) {
  const navigate = useNavigate();
  const storeGameId = useGameId();
  const gameId = gameIdProp ?? storeGameId;
  const sessionMetadataQuery = useSessions({ allGames: true });
  const sessionProcessingStatus = indexProcessingById(sessionMetadataQuery.data, [sessionId]);
  const processing = sessionProcessingStatus.byId.get(sessionId);
  const processingLoading = sessionProcessingStatus.isLoading || processing == null;
  const processingReady = !processingLoading && processing?.state === "ready";
  const { data: recap, isLoading, isError } = useSessionRecapWithEvidence(processingReady ? sessionId : null, gameId);
  const refreshProcessing = useCallback(() => { void sessionMetadataQuery.refetch(); }, [sessionMetadataQuery.refetch]);
  const { data: outlineData } = useTrackOutline(processingReady ? recap?.trackId : undefined, recap?.gameId ?? gameId);
  const { data: bounds } = useTrackSectorBoundaries(processingReady ? recap?.trackId : undefined, recap?.gameId ?? gameId);
  const [copied, setCopied] = useState(false);
  if (isLoading)
    return (
      <div className="p-6 text-center text-app-text-dim" aria-busy={processingLoading || processing?.state === "queued" || processing?.state === "processing"}>
        <ProcessingStatus processing={processing} loading={processingLoading} onRefresh={refreshProcessing} />
        {!processingLoading && processing?.state === "ready" && m.common_loading()}
      </div>
    );
  if (isError || !recap)
    return (
      <div className="p-6 text-center text-status-danger">
        <ProcessingStatus processing={processing} loading={processingLoading} onRefresh={refreshProcessing} />
        {!processingLoading && processing?.state === "ready" && <span role="alert">{m.common_error()}</span>}
      </div>
    );
  const copy = () => {
    navigator.clipboard.writeText(buildRecapText(recap)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };
  const analyse = () => {
    if (recap.bestLapId == null || processingLoading || processing?.state !== "ready") return;
    void navigate({
      to: `${getGameRoute(recap.gameId)}/sessions/${recap.sessionId}/replay/${recap.bestLapId}` as never,
    });
  };
  return <SessionRecapView recap={recap} gameId={recap.gameId} linkToAnalyse={linkToAnalyse} copied={copied} onCopy={copy} onAnalyse={analyse} outlineData={outlineData} bounds={bounds} processing={processing} processingLoading={processingLoading} onRefreshProcessing={refreshProcessing} />;
}
