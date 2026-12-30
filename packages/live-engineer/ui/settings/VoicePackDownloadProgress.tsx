import type { LiveEngineerVoicePackDownload } from "@raceiq/live-engineer-core/audio-package";

const BYTES_PER_MEGABYTE = 1024 * 1024;

export function formatVoicePackBytes(bytes: number, locale: string): string {
  return new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumFractionDigits: bytes < 10 * BYTES_PER_MEGABYTE ? 1 : 0 }).format(bytes / BYTES_PER_MEGABYTE);
}

export function VoicePackDownloadProgress({ download, label, locale }: { download: LiveEngineerVoicePackDownload; label: string; locale: string }) {
  const { receivedBytes, totalBytes } = download;
  const percent = totalBytes ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100)) : null;
  const received = formatVoicePackBytes(receivedBytes, locale);
  return <div className="space-y-1">
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      className="h-1.5 overflow-hidden rounded-full bg-app-progress-track"
    >
      <div className={`h-full rounded-full bg-app-accent transition-[width]${percent === null ? " w-1/3 animate-pulse" : ""}`} style={percent === null ? undefined : { width: `${percent}%` }} />
    </div>
    <p className="text-app-detail tabular-nums text-app-text-secondary">{totalBytes ? `${received} / ${formatVoicePackBytes(totalBytes, locale)}` : received}</p>
  </div>;
}
