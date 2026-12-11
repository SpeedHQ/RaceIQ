
import { Button } from "../host-components";
import { useAssistantUiHost } from "../host";

export function OutdatedReportNotice({ onRegenerate, disabled, className = "" }: { onRegenerate: () => void; disabled: boolean; className?: string }) {
  const { m } = useAssistantUiHost();
  return (
    <div role="status" className={`flex flex-wrap items-center gap-2 rounded-md border border-status-warning/30 bg-status-warning/5 px-2.5 py-1.5 ${className}`}>
      <p className="min-w-0 flex-1 text-app-caption text-status-warning">{m.aipanel_outdated_report()}</p>
      <Button type="button" variant="app-outline" size="app-sm" onClick={onRegenerate} disabled={disabled} className="shrink-0">
        {m.label_regenerate()}
      </Button>
    </div>
  );
}
