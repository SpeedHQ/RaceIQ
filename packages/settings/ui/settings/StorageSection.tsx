import { m } from "@raceiq/client-platform/messages";
import { formatBytes } from "@raceiq/client-platform/format/format-bytes";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { client } from "@raceiq/client-platform/rpc/platform-client";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { Button } from "@raceiq/client-ui/button";
import { Input } from "@raceiq/client-ui/input";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { SessionCleanupDialog } from "@raceiq/sessions-page/ui";
import { SessionDownsampleDialog } from "../storage/SessionDownsampleDialog";
import { useRecordingDirectoryStatus } from "../storage/recording-storage";
import { useSessionDownsampleStatus } from "../storage/session-downsample";
import { RecordingLayoutMigration } from "../storage/RecordingLayoutMigration";
import { SessionDownsampleSkipSummary } from "../storage/SessionDownsampleSkipSummary";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import type { GameStorageStats, SessionStorageStats } from "../../contracts";
import type { SessionCleanupRequest, SessionCleanupResult } from "@raceiq/shared/racing/sessions/cleanup"
import type { SessionDownsampleRequest, SessionDownsampleStatus } from "@raceiq/shared/racing/sessions/downsample"
import { tryGetGame } from "@raceiq/shared/games/registry";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { RecordingDirectoryControl } from "./RecordingDirectoryControl";
import { RecordingFrequencyControl } from "./RecordingFrequencyControl";
import { RecordingRetentionControls } from "./RecordingRetentionControls";
import { OpponentRemovalControls } from "./OpponentRemovalControls";
interface CacheStatus {
  bytesUsed: number;
  maxBytes: number;
  entries: number;
}

const FACTS = "space-y-2 rounded-lg bg-app-card-raised p-4 text-app-detail";

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <span className="text-app-text-secondary">{label}</span>
      <span className="text-right tabular-nums text-app-text">{value}</span>
    </div>
  );
}

function GameBreakdown({ gameId, stats }: { gameId: string; stats: GameStorageStats }) {
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-4 font-medium text-app-text">
        <span>{tryGetGame(gameId)?.displayName ?? gameId}</span>
        <span className="text-right tabular-nums">
          {stats.binCount + stats.gzCount} {m.storage_file_count()} — {formatBytes(stats.binBytes + stats.gzBytes)}
        </span>
      </div>
      <StatRow label={m.storage_uncompressed()} value={stats.binCount > 0 ? `${stats.binCount} — ${formatBytes(stats.binBytes)}` : "—"} />
      <StatRow label={m.storage_compressed()} value={stats.gzCount > 0 ? `${stats.gzCount} — ${formatBytes(stats.gzBytes)}` : "—"} />
    </div>
  );
}

function CacheSection() {
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const [draftMB, setDraftMB] = useState(String(displaySettings.cacheMaxMB ?? 256));
  const [status, setStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    setDraftMB(String(displaySettings.cacheMaxMB ?? 256));
  }, [displaySettings.cacheMaxMB]);

  const { data: cache, isError: cacheError } = useQuery<CacheStatus>({
    queryFn: async () => {
      const response = await fetch("/api/cache/status");
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      return response.json() as Promise<CacheStatus>;
    },
    queryKey: queryKeys.cacheStatus,
    refetchInterval: 5_000,
  });

  const usedFraction = cache && cache.maxBytes > 0 ? Math.min(1, cache.bytesUsed / cache.maxBytes) : 0;
  const usedPct = (usedFraction * 100).toFixed(1);

  const onSave = () => {
    const n = Number(draftMB);
    if (!Number.isFinite(n) || n < 16 || n > 2048) {
      setStatus("error");
      setErrorMsg(m.storage_cache_range_error());
      return;
    }
    setStatus("saving");
    setErrorMsg("");
    saveSettings.mutate(
      { cacheMaxMB: n },
      {
        onSuccess: () => {
          setStatus("saved");
          setTimeout(() => setStatus("idle"), 1500);
        },
        onError: (e) => {
          setStatus("error");
          setErrorMsg(e instanceof Error ? e.message : m.storage_save_failed());
        },
      },
    );
  };

  return (
    <SettingGroup title={m.storage_cache_title()} description={m.storage_cache_desc()}>
      {cacheError && <p className="text-app-detail text-status-danger" role="alert">{m.storage_load_failed()}</p>}
      {cache && (
        <div className={FACTS}>
          <StatRow label={m.storage_used()} value={`${formatBytes(cache.bytesUsed)} / ${formatBytes(cache.maxBytes)} (${usedPct}%)`} />
          <div className="h-2 overflow-hidden rounded-full bg-app-text/10">
            <div className="h-full transition-all" style={{ backgroundColor: "var(--storage-compressed)", width: `${usedFraction * 100}%` }} />
          </div>
          <p className="text-app-text-secondary">{cache.entries} {m.storage_cached_laps()}</p>
        </div>
      )}
      <div className="space-y-2">
        <SettingRow id="cache-size-limit" htmlFor="cache-size-limit" label={m.storage_cache_size_limit()} help={m.storage_cache_range_hint()}>
          <Input id="cache-size-limit" type="number" min={16} max={2048} value={draftMB} onChange={(e) => setDraftMB(e.target.value)} className="w-28 tabular-nums" />
          <Button className="!rounded-full" onClick={onSave} disabled={status === "saving" || draftMB === String(displaySettings.cacheMaxMB)}>
            {status === "saving" ? m.common_saving() : m.common_save()}
          </Button>
        </SettingRow>
        {status === "saved" && <p className="text-app-detail text-status-success">{m.storage_saved()}</p>}
        {status === "error" && <p className="text-app-detail text-status-danger">{errorMsg}</p>}
      </div>
    </SettingGroup>
  );
}

function useSessionStorageStats() {
  return useQuery<SessionStorageStats>({
    queryFn: async () => {
      const response = await client.api.storage.sessions.$get();
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      return response.json() as Promise<SessionStorageStats>;
    },
    queryKey: queryKeys.storageSessions,
    refetchInterval: 30_000,
  });
}

/** Only one job at a time may change the recordings. */
function useStorageLock() {
  const downsampleQuery = useSessionDownsampleStatus();
  const directoryStatus = useRecordingDirectoryStatus();
  return {
    downsampleQuery,
    operationBlocked: downsampleQuery.data?.status === "running" || downsampleQuery.isLoading || downsampleQuery.isError,
    movingDirectory: directoryStatus.data?.state === "moving",
  };
}

type StorageStats = ReturnType<typeof useSessionStorageStats>;
type StorageLock = ReturnType<typeof useStorageLock>;

const fileSummary = (count: number, bytes: number) => count > 0 ? `${count} ${m.storage_file_count()} — ${formatBytes(bytes)}` : m.label_none();

function StorageTotals({ data }: { data: SessionStorageStats }) {
  return (
    <div className={FACTS}>
      <StatRow label={m.storage_total_size()} value={formatBytes(data.totalBytes)} />
      <StatRow label={m.storage_uncompressed()} value={fileSummary(data.binCount, data.binBytes)} />
      <StatRow label={m.storage_compressed()} value={fileSummary(data.gzCount, data.gzBytes)} />
      {data.binCount > 0 && data.gzCount > 0 && <StatRow label={m.storage_space_saved()} value={`${((1 - data.gzBytes / (data.gzBytes + data.binBytes)) * 100).toFixed(0)}%`} />}
      {data.diskTotal > 0 && (
        <>
          <StatRow label={m.storage_disk_total()} value={formatBytes(data.diskTotal)} />
          <StatRow label={m.storage_disk_free()} value={formatBytes(data.diskFree)} />
        </>
      )}
    </div>
  );
}

function StorageByGame({ byGame }: { byGame: SessionStorageStats["byGame"] }) {
  const gameEntries = Object.entries(byGame).filter(([, stats]) => stats.binCount + stats.gzCount > 0);
  if (gameEntries.length === 0) return null;
  return (
    <div className="space-y-2">
      <p className="text-app-detail text-app-text-secondary">{m.storage_by_game()}</p>
      <div className={`${FACTS} space-y-4`}>
        {gameEntries.map(([gameId, stats]) => <GameBreakdown key={gameId} gameId={gameId} stats={stats} />)}
      </div>
    </div>
  );
}

function StorageContents({ data }: { data: SessionStorageStats }) {
  return (
    <>
      <StorageTotals data={data} />
      <StorageByGame byGame={data.byGame} />
      {data.total === 0 && <p className="text-app-detail text-app-text-secondary">{m.storage_no_files()}</p>}
    </>
  );
}

async function compressRecordings(): Promise<unknown> {
  const response = await authenticatedFetch("/api/storage/compress", { method: "POST" });
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const message = typeof body === "object" && body !== null && "error" in body && typeof body.error === "string"
      ? body.error
      : `${response.status} ${response.statusText}`;
    throw new Error(message);
  }
  return response.json();
}

function CompressRecordingsRow({ hasUncompressed, disabled, onSettled }: { hasUncompressed: boolean; disabled: boolean; onSettled: () => void }) {
  const compress = useMutation({ mutationFn: compressRecordings, onSettled });
  return (
    <div className="space-y-2">
      <SettingRow id="compress-recordings" label={m.storage_compress_now()} help={m.storage_recording_files_desc_suffix()}>
        {hasUncompressed && (
          <Button variant="outline" className="!rounded-full" onClick={() => compress.mutate()} disabled={compress.isPending || disabled}>
            {compress.isPending && <Loader2 className="size-3 animate-spin" />}
            {m.storage_compress_now()}
          </Button>
        )}
      </SettingRow>
      {hasUncompressed && compress.isSuccess && <p className="text-app-detail text-status-success">{m.storage_compress_complete()}</p>}
      {hasUncompressed && compress.isError && <p role="alert" className="text-app-detail text-status-danger">{compress.error.message}</p>}
    </div>
  );
}

function StorageFilesSection({ stats: { data, isLoading, isError, refetch }, lock: { operationBlocked, movingDirectory } }: { stats: StorageStats; lock: StorageLock }) {
  const isLocked = operationBlocked || movingDirectory;
  return (
    <SettingGroup title={m.storage_recording_files_title()} description={data && m.storage_recording_summary({ files: data.total, size: formatBytes(data.totalBytes) })}>
      <RecordingDirectoryControl disabled={isLoading || isError || isLocked} />
      <fieldset disabled={operationBlocked} className="min-w-0 empty:hidden">
        <RecordingLayoutMigration compact row />
      </fieldset>
      {isLoading && <p className="text-app-detail text-app-text-secondary">{m.common_loading()}</p>}
      {isError && <p className="text-app-detail text-status-danger" role="alert">{m.storage_load_failed()}</p>}
      {data && <StorageContents data={data} />}
      <CompressRecordingsRow hasUncompressed={!!data && data.binCount > 0} disabled={isLocked} onSettled={() => void refetch()} />
    </SettingGroup>
  );
}

function FreeSpaceSection({ stats: { isLoading }, lock: { downsampleQuery, operationBlocked, movingDirectory } }: { stats: StorageStats; lock: StorageLock }) {
  const queryClient = useQueryClient();
  const [cleanupRequest, setCleanupRequest] = useState<SessionCleanupRequest | null>(null);
  const [downsampleOpen, setDownsampleOpen] = useState(false);
  const [retryRequest, setRetryRequest] = useState<SessionDownsampleRequest | null>(null);
  const openDownsample = (request: SessionDownsampleRequest | null) => {
    setRetryRequest(request);
    setDownsampleOpen(true);
  };
  const completeCleanup = (result: SessionCleanupResult) => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.storageSessions }),
      queryClient.invalidateQueries({ queryKey: queryKeys.sessions }),
      queryClient.invalidateQueries({ queryKey: queryKeys.laps }),
      queryClient.invalidateQueries({ queryKey: queryKeys.cacheStatus }),
      queryClient.invalidateQueries({ queryKey: queryKeys.userTunes }),
    ]);
    if (result.failed.length === 0) setCleanupRequest(null);
  };

  return (
    <SettingGroup title={m.sessions_cleanup_free_space()}>
      <SettingRow id="downsample-recordings" label={m.storage_downsample_title()} help={m.storage_downsample_description()}>
        <Button variant="destructive-outline" className="!rounded-full" disabled={operationBlocked || movingDirectory || isLoading} onClick={() => openDownsample(null)}>{m.storage_downsample_action()}</Button>
      </SettingRow>
      {downsampleQuery.isLoading && <p role="status" className="text-app-detail text-app-text-secondary">{m.common_loading()}</p>}
      {downsampleQuery.isError && <p role="alert" className="text-app-detail text-status-danger">{m.storage_load_failed()} {downsampleQuery.error.message}</p>}
      {downsampleQuery.data && <DownsampleProgress status={downsampleQuery.data} disabled={operationBlocked} onRetry={openDownsample} />}
      <SettingRow id="free-space" label={m.sessions_cleanup_free_space()} help={m.sessions_cleanup_manual_explanation()}>
        <Button variant="destructive-outline" className="!rounded-full" disabled={operationBlocked || movingDirectory} onClick={() => setCleanupRequest({ mode: "older-than", olderThanDays: 30 })}>{m.sessions_cleanup_free_space()}</Button>
      </SettingRow>
      <SessionCleanupDialog request={cleanupRequest} onClose={() => setCleanupRequest(null)} onCompleted={completeCleanup} />
      {downsampleOpen && (
        <SessionDownsampleDialog
          key={JSON.stringify(retryRequest)}
          open={downsampleOpen}
          busy={operationBlocked}
          initialRequest={retryRequest}
          onClose={() => { setDownsampleOpen(false); setRetryRequest(null); }}
          onStarted={() => { setRetryRequest(null); void downsampleQuery.refetch(); }}
        />
      )}
    </SettingGroup>
  );
}

function downsampleTitle(status: SessionDownsampleStatus["status"]) {
  if (status === "running") return m.storage_downsample_running();
  if (status === "success") return m.storage_downsample_success();
  return status === "partial" ? m.storage_downsample_partial() : m.storage_downsample_error();
}

function DownsampleFailures({ failed }: { failed: SessionDownsampleStatus["failed"] }) {
  if (failed.length === 0) return null;
  return (
    <div role="alert">
      <p className="font-medium">{m.storage_downsample_failed()}</p>
      <ul className="text-status-danger">{failed.map((item, index) => <li key={`${item.sessionIds.join("-")}-${index}`}>{item.message}</li>)}</ul>
    </div>
  );
}

function DownsampleProgress({ status, disabled, onRetry }: { status: SessionDownsampleStatus; disabled: boolean; onRetry: (request: SessionDownsampleRequest) => void }) {
  if (status.status === "idle") return null;
  const busy = status.status === "running";
  const { request } = status;
  const tone = status.status === "success" ? "text-status-success" : "text-status-danger";
  return (
    <section aria-live="polite" aria-label={busy ? m.storage_downsample_running() : undefined} className={FACTS}>
      <p className={`font-medium ${busy ? "text-app-text" : tone}`}>{downsampleTitle(status.status)}</p>
      <p className="text-app-text-secondary">{m.storage_downsample_progress({ done: status.done, total: status.total })}</p>
      <p className="text-app-text-secondary">{m.storage_downsample_results({ files: status.convertedFiles, size: formatBytes(status.freedBytes) })}</p>
      {status.error && <p role="alert" className="text-status-danger">{status.error}</p>}
      <SessionDownsampleSkipSummary skips={status.skipped} title={m.storage_downsample_skipped()} />
      <DownsampleFailures failed={status.failed} />
      {(status.status === "partial" || status.status === "error") && request && (
        <Button variant="outline" className="!rounded-full" disabled={disabled} onClick={() => onRetry(request)}>{m.storage_downsample_retry()}</Button>
      )}
    </section>
  );
}

export function StorageSection() {
  const stats = useSessionStorageStats();
  const lock = useStorageLock();
  return (
    <div className="space-y-9">
      <RecordingFrequencyControl row />
      <StorageFilesSection stats={stats} lock={lock} />
      <CacheSection />
      <RecordingRetentionControls />
      <FreeSpaceSection stats={stats} lock={lock} />
      <OpponentRemovalControls />
    </div>
  );
}
