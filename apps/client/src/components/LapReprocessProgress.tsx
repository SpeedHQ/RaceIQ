import { useEffect } from "react";
import { CheckCircle2, RefreshCw, TriangleAlert, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { m } from "@/paraglide/messages";
import { telemetryStore, useTelemetryStore, type TelemetryState } from "@/stores/telemetry";

const COMPLETE_DISMISS_MS = 5000;

type ReprocessProgress = NonNullable<TelemetryState["reprocessProgress"]>;

function statusIcon(finished: boolean, succeeded: boolean) {
  if (!finished) return { Icon: RefreshCw, iconClass: "animate-spin text-status-info" };
  if (succeeded) return { Icon: CheckCircle2, iconClass: "text-status-success" };
  return { Icon: TriangleAlert, iconClass: "text-status-danger" };
}

function statusMessage(progress: ReprocessProgress, finished: boolean, succeeded: boolean): string {
  if (!finished) return m.root_reprocessing_progress({ done: String(progress.done), total: String(progress.total) });
  if (succeeded) return m.root_all_sessions_updated();
  return m.root_reprocessing_partial({ failed: String(progress.failed), total: String(progress.total) });
}

export function LapReprocessProgress() {
  const progress = useTelemetryStore((state) => state.reprocessProgress);
  const finished = progress !== null && progress.done >= progress.total;
  const succeeded = finished && progress.failed === 0;

  useEffect(() => {
    if (!succeeded) return;
    const timer = setTimeout(() => telemetryStore.actions.setReprocessProgress(null), COMPLETE_DISMISS_MS);
    return () => clearTimeout(timer);
  }, [succeeded]);

  if (!progress) return null;

  const title = finished ? m.root_reprocessing_complete() : m.root_reprocessing();
  const percent = progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  const { Icon, iconClass } = statusIcon(finished, succeeded);

  return (
    <div role="status" aria-label={title} className="fixed right-4 bottom-4 z-50 w-72 rounded-lg border border-status-info/30 bg-app-surface p-4 shadow-xl">
      <div className="mb-2 flex items-center gap-2">
        <Icon aria-hidden="true" className={`size-4 shrink-0 ${iconClass}`} />
        <span className="flex-1 text-sm font-semibold text-app-text">{title}</span>
        {finished && (
          <Button type="button" variant="ghost" size="icon-xs" aria-label={m.common_close()} onClick={() => telemetryStore.actions.setReprocessProgress(null)}>
            <X aria-hidden="true" />
          </Button>
        )}
      </div>
      <p className={`mb-3 text-xs ${finished && !succeeded ? "text-status-danger" : "text-app-text-muted"}`}>
        {statusMessage(progress, finished, succeeded)}
      </p>
      <div
        role="progressbar"
        aria-label={title}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.done}
        aria-valuetext={`${percent}%`}
        className="h-2 w-full overflow-hidden rounded-full bg-app-text/10"
      >
        <div className={`h-full rounded-full transition-all duration-300 ${succeeded ? "bg-status-success" : "bg-status-info"}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}
