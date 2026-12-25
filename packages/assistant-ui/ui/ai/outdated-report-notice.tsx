import type { AnalysisStaleReason } from "@raceiq/shared/racing/laps/lap-reprocess";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

export function OutdatedReportNotice({
  onRegenerate,
  disabled,
  reason,
  className = "",
}: {
  onRegenerate: () => void;
  disabled: boolean;
  reason?: AnalysisStaleReason;
  className?: string;
}) {
  const message = reason === "lap-redetected" ? m.aipanel_outdated_report_lap_redetected() : m.aipanel_outdated_report();
  return (
    <div role="status" className={`flex flex-wrap items-center gap-2 rounded-md border border-status-warning/30 bg-status-warning/5 px-2.5 py-1.5 ${className}`}>
      <p className="min-w-0 flex-1 text-app-caption text-status-warning">{message}</p>
      <Button type="button" variant="app-outline" size="app-sm" onClick={onRegenerate} disabled={disabled} className="shrink-0">
        {m.label_regenerate()}
      </Button>
    </div>
  );
}
