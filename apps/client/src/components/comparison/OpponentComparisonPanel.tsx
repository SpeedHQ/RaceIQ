import type { OpponentLapCatalog, OpponentLapComparison, OpponentLapSummary } from "@raceiq/lap-replay-contracts";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { AlertTriangle, Info } from "lucide-react";
import type { ReactNode } from "react";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import { Button } from "@raceiq/client-ui/button";
import { OpponentQueryError } from "@raceiq/client-platform/hooks/opponents";
import { m } from "@raceiq/client-platform/messages";
import { OpponentComparisonResult, useOpponentExport } from "./OpponentComparisonResult";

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

const UNAVAILABLE_CODES = ["SOURCE_CHANGED", "OPPONENT_LAP_NOT_FOUND", "OPPONENT_DATA_UNAVAILABLE"];

function RefreshButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <Button type="button" variant="app-outline" size="app-sm" onClick={onClick}>{label}</Button>;
}

/** The recorded opponents are gone, whatever the index says. */
function sourceErrorState(code: string | null | undefined) {
  if (code === "OPPONENT_DATA_REMOVED") return <OpponentState tone="info" state="removed">{m.compare_opponent_removed()}</OpponentState>;
  if (code && UNAVAILABLE_CODES.includes(code)) return <OpponentState tone="info" state={code === "SOURCE_CHANGED" ? "source-changed" : "unavailable"}>{m.analyse_unavailable()}</OpponentState>;
  return null;
}

function catalogSourceState(catalog: OpponentLapCatalog | undefined) {
  if (!catalog) return null;
  const { opponentRetention, opponentAvailability } = catalog;
  if (opponentRetention === "removed") return <OpponentState tone="info" state="removed">{m.compare_opponent_removed()}</OpponentState>;
  if (opponentRetention === "not-recorded") return <OpponentState tone="info" state="not-recorded">{m.compare_opponent_not_recorded()}</OpponentState>;
  if (opponentAvailability === "corrupt") return <OpponentState tone="info" state="corrupt">{m.storage_opponents_skip_invalid_source()}</OpponentState>;
  if (opponentAvailability === "missing") return <OpponentState tone="info" state="missing">{m.lmu_state_missing()}</OpponentState>;
  return null;
}

function queryErrorState(error: Error | null, code: string | null | undefined, onRefreshStatus: () => void) {
  if (!error) return null;
  if (code === "OPPONENT_INDEX_FAILED") return <OpponentState tone="error" state="failed" action={<RefreshButton label={m.recording_processing_refresh()} onClick={onRefreshStatus} />}>
    <span>{m.compare_opponent_index_failed()}</span><span>{error.message}</span>
  </OpponentState>;
  if (code === "OPPONENT_INDEX_NOT_READY") return <OpponentState tone="waiting" state="not-ready">{m.compare_loading()}</OpponentState>;
  return <OpponentState tone="error" className="min-h-48 items-center justify-center" action={<RefreshButton label={m.label_retry()} onClick={onRefreshStatus} />}>{m.compare_load_failed()}</OpponentState>;
}

function unfinishedIndexState(indexState: OpponentLapCatalog["indexState"], playerLap: LapMeta | null, onRefreshStatus: () => void) {
  switch (indexState) {
    case "waiting-finalization": return <OpponentState tone="waiting" state="waiting-finalization">{m.compare_opponent_index_waiting()}</OpponentState>;
    case "queued": return <OpponentState tone="waiting" state="queued">{m.compare_opponent_index_queued()}</OpponentState>;
    case "building": return <OpponentState tone="waiting" state="building">{m.compare_opponent_index_building()}</OpponentState>;
    case "failed": return <OpponentState tone="error" state="failed" action={<RefreshButton label={m.recording_processing_refresh()} onClick={onRefreshStatus} />}>
      <span>{m.compare_opponent_index_failed()}</span>
      {playerLap?.processing.state === "failed" && playerLap.processing.stage === "opponent-index" && <span>{playerLap.processing.error}</span>}
    </OpponentState>;
    case "not-required": return <OpponentState tone="info" state="not-required">{m.sessions_opponents_unavailable()}</OpponentState>;
    default: return null;
  }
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
  const lapExport = useOpponentExport();
  const processingNotice = processingLap && <LapProcessingNotice lap={processingLap} onRefresh={onProcessingRefresh} />;
  if (loading) return processingNotice ?? <div className="flex min-h-48 items-center justify-center"><LoadingIndicator label={m.compare_loading()} /></div>;
  const code = error instanceof OpponentQueryError ? error.code : undefined;
  const failure = sourceErrorState(code) ?? catalogSourceState(catalog) ?? queryErrorState(error, code, onRefreshStatus);
  if (failure) return failure;
  if (!catalog) return processingNotice ?? <OpponentState tone="info">{m.compare_select_two_laps()}</OpponentState>;
  const waiting = unfinishedIndexState(catalog.indexState, playerLap, onRefreshStatus) ?? processingNotice;
  if (waiting) return waiting;
  if (hasSelection && !selectionValid) return <OpponentState tone="info" state="source-changed">{m.analyse_unavailable()}</OpponentState>;
  if (summary) return <OpponentComparisonResult summary={summary} comparison={comparison} playerLap={playerLap} selectionValid={selectionValid} sourceRevision={catalog.sourceRevision} lapExport={lapExport} replay={replay} />;
  return catalog.laps.length === 0
    ? <OpponentState tone="info" state="ready-empty">{m.compare_opponent_no_laps()}</OpponentState>
    : <OpponentState tone="info" state="ready">{m.compare_opponent_lap()}</OpponentState>;
}
