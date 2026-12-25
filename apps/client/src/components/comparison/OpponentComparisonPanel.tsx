import { EMPTY_VALUE, formatSignedSeconds } from "@raceiq/shared/core/delta-format";
import type { OpponentLapCatalog, OpponentLapComparison, OpponentLapSummary } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { AlertTriangle, Info } from "lucide-react";
import { type ReactNode, useState } from "react";
import { LoadingIndicator } from "@/components/LoadingIndicator";
import { Button } from "@raceiq/client-ui/button";
import { OpponentQueryError } from "@raceiq/client-platform/hooks/opponents";
import { exportLapsZip } from "@raceiq/client-platform/media/lap-export";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";

export function lapProcessingMessage(lap: LapMeta) {
  return lap.processing.state === "queued" ? m.recording_processing_queued()
    : lap.processing.state === "processing" ? m.recording_processing_running()
      : lap.processing.state === "failed" ? m.recording_processing_failed({ error: lap.processing.error })
        : null;
}

export function LapProcessingNotice({ lap, onRefresh }: { lap: LapMeta; onRefresh: () => void }) {
  const processing = lap.processing;
  if (processing.state === "ready") return null;
  const pending = processing.state === "queued" || processing.state === "processing";
  return <div className="flex flex-wrap items-center gap-2 text-sm text-app-text-secondary" data-processing-state={processing.state}>
    {pending && <span aria-hidden="true" className="size-3 shrink-0 rounded-full border border-app-border-input border-t-app-accent motion-safe:animate-spin" />}
    <span role={pending ? "status" : "alert"} aria-live={pending ? "polite" : "assertive"}>{lapProcessingMessage(lap)}</span>
    {!pending && <Button type="button" variant="app-outline" size="app-sm" onClick={onRefresh}>{m.recording_processing_refresh()}</Button>}
  </div>;
}

const STATE_TONE_CLASS = {
  info: "text-app-text-secondary",
  waiting: "text-app-text-secondary",
  error: "text-status-danger",
} as const;

export function OpponentState({ tone, state, title, action, className = "", children }: {
  tone: keyof typeof STATE_TONE_CLASS;
  state?: string;
  title?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const icon = tone === "waiting"
    ? <span aria-hidden="true" className="mt-0.5 size-4 shrink-0 rounded-full border-2 border-app-border-input border-t-app-accent motion-safe:animate-spin" />
    : tone === "error"
      ? <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
      : <Info size={16} aria-hidden="true" className="mt-0.5 shrink-0" />;
  return <div role={tone === "error" ? "alert" : "status"} data-opponent-state={state} className={`flex gap-3 p-4 text-sm ${STATE_TONE_CLASS[tone]} ${className}`}>
    {icon}
    <div className="flex min-w-0 flex-col items-start gap-2">
      {title && <p className="text-app-subtext font-semibold text-app-text">{title}</p>}
      <div className="flex flex-wrap items-center gap-2">{children}</div>
      {action}
    </div>
  </div>;
}

function deltaColor(value: number | null) {
  return value == null || value === 0 ? undefined : { color: value < 0 ? "var(--delta-gain)" : "var(--delta-loss)" };
}

export function OpponentComparisonPanel({
  catalog,
  summary,
  comparison,
  loading,
  error,
  playerLap,
  processingLap,
  selectionValid,
  hasSelection,
  onRefreshStatus,
  onProcessingRefresh,
  replay,
}: {
  catalog: OpponentLapCatalog | undefined;
  summary: OpponentLapSummary | undefined;
  comparison: OpponentLapComparison | undefined;
  loading: boolean;
  error: Error | null;
  playerLap: LapMeta | null;
  processingLap: LapMeta | null;
  selectionValid: boolean;
  hasSelection: boolean;
  onRefreshStatus: () => void;
  onProcessingRefresh: () => void;
  replay: ReactNode;
}) {
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const resolved = (value: { state: string; value: number | null } | undefined) =>
    value?.state === "ok" && typeof value.value === "number" && Number.isFinite(value.value) ? value.value : null;
  const delta = resolved(comparison?.lapDeltaSeconds);
  const refreshButton = <Button type="button" variant="app-outline" size="app-sm" onClick={onRefreshStatus}>{m.recording_processing_refresh()}</Button>;
  if (loading) return processingLap
    ? <LapProcessingNotice lap={processingLap} onRefresh={onProcessingRefresh} />
    : <div className="flex min-h-48 items-center justify-center"><LoadingIndicator label={m.compare_loading()} /></div>;
  if (error instanceof OpponentQueryError && error.code === "OPPONENT_DATA_REMOVED") {
    return <OpponentState tone="info" state="removed">{m.compare_opponent_removed()}</OpponentState>;
  }
  if (error instanceof OpponentQueryError && ["SOURCE_CHANGED", "OPPONENT_LAP_NOT_FOUND", "OPPONENT_DATA_UNAVAILABLE"].includes(error.code ?? "")) {
    return <OpponentState tone="info" state={error.code === "SOURCE_CHANGED" ? "source-changed" : "unavailable"}>{m.analyse_unavailable()}</OpponentState>;
  }
  if (catalog?.opponentRetention === "removed") return <OpponentState tone="info" state="removed">{m.compare_opponent_removed()}</OpponentState>;
  if (catalog?.opponentRetention === "not-recorded") return <OpponentState tone="info" state="not-recorded">{m.compare_opponent_not_recorded()}</OpponentState>;
  if (catalog?.opponentAvailability === "missing" || catalog?.opponentAvailability === "corrupt") return <OpponentState tone="info" state={catalog.opponentAvailability}>{catalog.opponentAvailability === "corrupt" ? m.storage_opponents_skip_invalid_source() : m.lmu_state_missing()}</OpponentState>;
  if (error instanceof OpponentQueryError && error.code === "OPPONENT_INDEX_FAILED") return <OpponentState tone="error" state="failed" action={refreshButton}>
    <span>{m.compare_opponent_index_failed()}</span><span>{error.message}</span>
  </OpponentState>;
  if (error instanceof OpponentQueryError && error.code === "OPPONENT_INDEX_NOT_READY") return <OpponentState tone="waiting" state="not-ready">{m.compare_loading()}</OpponentState>;
  if (error) return <OpponentState tone="error" className="min-h-48 items-center justify-center" action={<Button type="button" variant="app-outline" size="app-sm" onClick={onRefreshStatus}>{m.label_retry()}</Button>}>{m.compare_load_failed()}</OpponentState>;
  if (!catalog) return processingLap
    ? <LapProcessingNotice lap={processingLap} onRefresh={onProcessingRefresh} />
    : <OpponentState tone="info">{m.compare_select_two_laps()}</OpponentState>;
  if (catalog.indexState === "waiting-finalization") return <OpponentState tone="waiting" state="waiting-finalization">{m.compare_opponent_index_waiting()}</OpponentState>;
  if (catalog.indexState === "queued") return <OpponentState tone="waiting" state="queued">{m.compare_opponent_index_queued()}</OpponentState>;
  if (catalog.indexState === "building") return <OpponentState tone="waiting" state="building">{m.compare_opponent_index_building()}</OpponentState>;
  if (catalog.indexState === "failed") return <OpponentState tone="error" state="failed" action={refreshButton}>
    <span>{m.compare_opponent_index_failed()}</span>
    {playerLap?.processing.state === "failed" && playerLap.processing.stage === "opponent-index" && <span>{playerLap.processing.error}</span>}
  </OpponentState>;
  if (catalog.indexState === "not-required") return <OpponentState tone="info" state="not-required">{m.sessions_opponents_unavailable()}</OpponentState>;
  if (processingLap) return <LapProcessingNotice lap={processingLap} onRefresh={onProcessingRefresh} />;
  if (hasSelection && !selectionValid) return <OpponentState tone="info" state="source-changed">{m.analyse_unavailable()}</OpponentState>;
  if (!summary && catalog.laps.length === 0) return <OpponentState tone="info" state="ready-empty">{m.compare_opponent_no_laps()}</OpponentState>;
  if (!summary) return <OpponentState tone="info" state="ready">{m.compare_opponent_lap()}</OpponentState>;
  const reasons: Record<OpponentLapSummary["reasons"][number], string> = {
    "partial-lap": m.compare_opponent_coverage_partial(),
    "invalid-lap": m.sessions_cleanup_invalid(),
    "unknown-validity": `${m.driver_validity()}: ${m.common_unknown()}`,
    "restricted-channels": m.compare_opponent_restricted_channels(),
    "missing-timing": `${m.label_lap_time()}: ${m.analyse_unavailable()}`,
    "missing-distance": m.compare_telemetry_unavailable(),
    "missing-position": m.spectate_pose_unavailable(),
    "no-comparable-data": m.compare_telemetry_unavailable(),
  };
  return <section className="min-h-48 p-4" data-testid="opponent-comparison" data-opponent-state="ready" data-mode={comparison?.mode ?? summary.mode}>
    <header className="mb-4 flex flex-wrap items-baseline justify-between gap-2 border-b border-app-border pb-3">
      <h2 className="text-app-subtext font-semibold">{summary.driverName ?? m.compare_reference_opponents()} · {summary.carName ?? m.compare_car_fallback()}</h2>
      <span className="text-app-caption text-app-text-secondary">{m.compare_lap_label()} {summary.lapNumber ?? EMPTY_VALUE} · {summary.coverage === "complete" ? m.compare_opponent_coverage_complete() : m.compare_opponent_coverage_partial()} · {summary.validity === "valid" ? m.sessions_cleanup_valid() : summary.validity === "invalid" ? m.sessions_cleanup_invalid() : m.common_unknown()}</span>
    </header>
    <dl className="mt-3 grid grid-cols-1 gap-3 @md/workspace:grid-cols-3">
      <div><dt className="text-app-caption text-app-text-muted">{m.compare_lap_a()}</dt><dd className="tabular-nums">{playerLap ? formatLapTime(playerLap.lapTime) : EMPTY_VALUE}</dd></div>
      <div><dt className="text-app-caption text-app-text-muted">{m.compare_opponent_lap()}</dt><dd className="tabular-nums">{resolved(summary.lapTime) == null ? EMPTY_VALUE : formatLapTime(resolved(summary.lapTime)!)}</dd></div>
      <div><dt className="text-app-caption text-app-text-muted">{m.compare_time_delta()}</dt><dd className="tabular-nums" style={deltaColor(delta)}>{formatSignedSeconds(delta)}</dd></div>
    </dl>
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <Button type="button" variant="app-outline" size="app-sm"
        disabled={exporting || !playerLap || !selectionValid}
        onClick={async () => {
          if (!playerLap || !selectionValid) return;
          setExportError(null);
          setExporting(true);
          try {
            await exportLapsZip({ lapIds: [playerLap.id], opponent: { opponentLapId: summary.opponentLapId, sourceRevision: catalog.sourceRevision } });
          } catch (cause) { setExportError(cause instanceof Error ? cause.message : String(cause)); }
          finally { setExporting(false); }
        }}>{exporting ? m.analyse_exporting() : m.label_export()}</Button>
      {exportError && <p role="alert" className="text-app-caption text-status-danger">{exportError}</p>}
    </div>
    {comparison?.sectorDeltas.length ? <section className="mt-4" aria-label={m.compare_overview_title()}>
      <h3 className="mb-2 text-app-caption font-semibold text-app-text-muted">{m.compare_overview_title()}</h3>
      <ul className="grid grid-cols-1 gap-2 @md/workspace:grid-cols-2">
        {comparison.sectorDeltas.map((sector) => {
          const value = resolved(sector.deltaSeconds);
          const sectorNumber = sector.semanticId.match(/\.s(\d+)$/)?.[1];
          return <li key={sector.semanticId} data-semantic-id={sector.semanticId} className="flex justify-between gap-3 rounded border border-app-border px-3 py-2">
            <span>{sectorNumber ? m.tunes_sector_title({ number: sectorNumber }) : sector.semanticId}</span><span className="tabular-nums" style={deltaColor(value)}>{formatSignedSeconds(value)}</span>
          </li>;
        })}
      </ul>
    </section> : null}
    {replay}
    {summary.reasons.length > 0 && <p className="mt-3 text-app-caption text-app-text-muted">{[...new Set(summary.reasons.map((reason) => reasons[reason]))].join(" · ")}</p>}
  </section>;
}
