import { useMemo } from "react";
import { projectDelta, type DeltaProjection } from "../../lib/overlay-widgets/delta";
import { formatSignedSeconds, type WidgetStatus } from "../../lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";
import { m } from "@raceiq/client-platform/messages";

const TONE_TEXT = { ahead: "text-status-success", behind: "text-status-danger", even: "text-app-text", none: "text-app-text-muted" } as const;
const TONE_BAR = { ahead: "bg-status-success", behind: "bg-status-danger", even: "bg-app-text-muted", none: "bg-transparent" } as const;

export function DeltaWidget({ unit }: { unit: "metric" | "imperial" }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<DeltaProjection | undefined>(
    () => feed.schema && feed.frame ? projectDelta(feed.schema, feed.frame) : undefined,
    [feed.schema, feed.frame],
  );
  const status: WidgetStatus = feed.status !== "live" ? feed.status : projection?.state ?? "waiting";
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <section className={`${TIMING_PANEL} relative grid w-full grid-cols-[1fr_auto_1fr] items-stretch gap-1 px-1 py-0.5`} aria-label={m.overlays_timing_delta_title()}>
          <div className="relative min-w-0 overflow-hidden bg-app-surface-alt">
            <div className={`absolute inset-y-0 right-0 ${TONE_BAR[projection.tone]}`} style={{ width: `${Math.max(0, -projection.barFraction) * 100}%` }} />
          </div>
          <div className={`min-w-24 self-center text-center text-xl leading-none font-bold tabular-nums ${TONE_TEXT[projection.tone]}`}>{formatSignedSeconds(projection.deltaS)}</div>
          <div className="relative min-w-0 overflow-hidden bg-app-surface-alt">
            <div className={`absolute inset-y-0 left-0 ${TONE_BAR[projection.tone]}`} style={{ width: `${Math.max(0, projection.barFraction) * 100}%` }} />
          </div>
        </section>
      )}
    </TimingWidgetFrame>
  );
}
