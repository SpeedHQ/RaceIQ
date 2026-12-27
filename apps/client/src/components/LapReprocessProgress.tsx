import { useEffect } from "react";
import { CheckCircle2, RefreshCw, TriangleAlert } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { telemetryStore, useTelemetryStore, type TelemetryState } from "@raceiq/client-platform/stores/telemetry";
import { ProcessingNoticeCard } from "./ProcessingNoticeCard";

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
    <ProcessingNoticeCard
      title={title}
      icon={<Icon aria-hidden="true" className={`size-4 shrink-0 ${iconClass}`} />}
      className="z-50"
      onClose={finished ? () => telemetryStore.actions.setReprocessProgress(null) : undefined}
    >
      <p className={`mt-2 mb-3 text-xs ${finished && !succeeded ? "text-status-danger" : "text-app-text-muted"}`}>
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
    </ProcessingNoticeCard>
  );
}
