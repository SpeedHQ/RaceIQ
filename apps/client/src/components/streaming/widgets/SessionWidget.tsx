import { useMemo } from "react";
import { projectSession, type SessionProjection } from "@/lib/overlay-widgets/session";
import { formatClock, type WidgetStatus } from "@/lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "@/lib/overlay-widgets/timing-feed";
import { m } from "@/paraglide/messages";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";

export function SessionWidget({ unit }: { unit: "metric" | "imperial" }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<SessionProjection | undefined>(
    () => feed.schema && feed.frame ? projectSession(feed.schema, feed.frame) : undefined,
    [feed.schema, feed.frame],
  );
  const status: WidgetStatus = feed.status !== "live" ? feed.status : projection?.state ?? "waiting";
  const lap = projection?.state === "live" && projection.lapNumber !== undefined
    ? projection.totalLaps !== undefined ? `${projection.lapNumber} / ${projection.totalLaps}` : String(projection.lapNumber)
    : projection?.state === "live" && projection.totalLaps !== undefined ? `— / ${projection.totalLaps}` : "—";
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <section className={`${TIMING_PANEL} grid w-full grid-cols-3 gap-4 px-3 py-3`}>
          {[
            [m.overlays_timing_session_type(), projection.sessionType ?? "—"],
            [m.overlays_timing_session_time_left(), formatClock(projection.timeLeftS)],
            [projection.lapsRemaining !== undefined ? m.overlays_timing_session_laps_remaining() : m.overlays_timing_session_lap(), projection.lapsRemaining !== undefined ? String(projection.lapsRemaining) : lap],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <div className="text-app-caption uppercase tracking-wide text-app-text-muted">{label}</div>
              <div className="truncate text-xl font-bold tabular-nums">{value}</div>
            </div>
          ))}
        </section>
      )}
    </TimingWidgetFrame>
  );
}
