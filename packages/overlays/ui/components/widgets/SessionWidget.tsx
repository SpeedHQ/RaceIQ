import { useMemo } from "react";
import { projectSession, type SessionProjection } from "../../lib/overlay-widgets/session";
import { formatClock, type WidgetStatus } from "../../lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";
import { sessionLapText } from "./widget-format";
import { m } from "@raceiq/client-platform/messages";

export function SessionWidget({ unit }: { unit: "metric" | "imperial" }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<SessionProjection | undefined>(
    () => feed.schema && feed.frame ? projectSession(feed.schema, feed.frame) : undefined,
    [feed.schema, feed.frame],
  );
  const status: WidgetStatus = feed.status !== "live" ? feed.status : projection?.state ?? "waiting";
  const lap = projection?.state === "live" ? sessionLapText(projection.lapNumber, projection.totalLaps) : "—";
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <section className={`${TIMING_PANEL} grid w-full grid-cols-3 items-center gap-4 px-3.5 py-3`}>
          {[
            [m.overlays_timing_session_type(), projection.sessionType ?? "—"],
            [m.overlays_timing_session_time_left(), formatClock(projection.timeLeftS)],
            [projection.lapsRemaining !== undefined ? m.overlays_timing_session_laps_remaining() : m.overlays_timing_session_lap(), projection.lapsRemaining !== undefined ? String(projection.lapsRemaining) : lap],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <div className="text-app-label text-app-text-muted">{label}</div>
              <div className={`mt-1 truncate text-app-visualization-value leading-none tabular-nums ${value === "—" ? "" : "font-semibold"}`}>{value}</div>
            </div>
          ))}
        </section>
      )}
    </TimingWidgetFrame>
  );
}
