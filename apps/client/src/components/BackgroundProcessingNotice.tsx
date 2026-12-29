import { useState } from "react";
import { RefreshCw } from "lucide-react";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { ProcessingNoticeCard } from "./ProcessingNoticeCard";

export function BackgroundProcessingNotice() {
  const processing = useTelemetryStore((state) => state.backgroundProcessing);
  return processing ? <DismissibleNotice /> : null;
}

/** Mounted once per processing run, so a dismissal lasts only until the next run. */
function DismissibleNotice() {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  return (
    <ProcessingNoticeCard
      title={m.background_processing()}
      icon={<RefreshCw aria-hidden="true" className="size-4 shrink-0 animate-spin text-status-info" />}
      className="z-30"
      onClose={() => setDismissed(true)}
    />
  );
}
