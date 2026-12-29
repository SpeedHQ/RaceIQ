import { useMemo } from "react";
import { projectDelta, type DeltaProjection } from "../../lib/overlay-widgets/delta";
import { formatLapTime, formatSignedSeconds, type WidgetStatus } from "../../lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";
import { DotNumber } from "@raceiq/client-ui/dot-number";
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
        <section className={`${TIMING_PANEL} flex w-full items-center gap-3 px-3.5 py-2`} aria-label={m.overlays_timing_delta_title()}>
          <div className="w-24 shrink-0">
            <div className="text-app-label text-app-text-muted">
              {projection.reference === "last" ? m.streaming_last_lap() : m.overlays_timing_delta_best_lap()}
            </div>
            <div className="text-sm font-semibold tabular-nums">{formatLapTime(projection.bestLapS)}</div>
          </div>
          <div className="relative h-6 min-w-0 flex-1 overflow-hidden bg-app-selected">
            <div className="absolute inset-y-0 left-1/2 w-px bg-app-text-muted" />
            <div
              className={`absolute inset-y-0 ${TONE_BAR[projection.tone]}`}
              style={projection.barFraction >= 0
                ? { left: "50%", width: `${projection.barFraction * 50}%` }
                : { right: "50%", width: `${-projection.barFraction * 50}%` }}
            />
          </div>
          <div className={`flex w-28 shrink-0 justify-end text-2xl leading-none ${TONE_TEXT[projection.tone]}`}><DotNumber value={formatSignedSeconds(projection.deltaS)} /></div>
        </section>
      )}
    </TimingWidgetFrame>
  );
}
