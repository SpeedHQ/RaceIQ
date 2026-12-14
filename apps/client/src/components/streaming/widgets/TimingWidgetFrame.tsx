import type { ReactNode } from "react";
import type { WidgetStatus } from "@/lib/overlay-widgets/timing-common";
import { m } from "@/paraglide/messages";

export const TIMING_PANEL = "min-w-0 max-w-full rounded-lg border border-app-border/70 bg-app-surface/95 shadow-xl backdrop-blur-sm";

function statusText(status: Exclude<WidgetStatus, "live">): string {
  switch (status) {
    case "disconnected": return m.streaming_disconnected();
    case "stale": return m.streaming_stale();
    case "unsupported": return m.streaming_unavailable_game();
    case "waiting": return m.streaming_waiting();
  }
}

/** Transparent canvas cell: shows the status panel unless `status` is `live`, then the widget body. */
export function TimingWidgetFrame({ status, children }: { status: WidgetStatus; children: ReactNode }) {
  return (
    <div className={`flex h-full w-full justify-start overflow-hidden p-2 text-app-text ${status === "live" ? "items-stretch" : "items-start"}`}>
      {status === "live"
        ? children
        : <div className={`${TIMING_PANEL} p-3 text-xs font-medium`} role="status">{statusText(status)}</div>}
    </div>
  );
}
