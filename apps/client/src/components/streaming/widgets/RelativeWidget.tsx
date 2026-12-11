import { useMemo } from "react";
import { projectRelative, type RelativeProjection, type RelativeRow } from "@/lib/overlay-widgets/relative";
import { formatSignedSeconds, type WidgetStatus } from "@/lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "@/lib/overlay-widgets/timing-feed";
import { m } from "@/paraglide/messages";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";

function rowLabel(row: RelativeRow): string {
  if (row.name) return row.name;
  if (row.role === "ahead") return m.overlays_timing_relative_ahead();
  if (row.role === "behind") return m.overlays_timing_relative_behind();
  return "—";
}

export function RelativeWidget({ unit }: { unit: "metric" | "imperial" }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<RelativeProjection | undefined>(
    () => feed.schema && feed.frame ? projectRelative(feed.schema, feed.frame) : undefined,
    [feed.schema, feed.frame],
  );
  const status: WidgetStatus = feed.status !== "live" ? feed.status : !projection || projection.state === "waiting" ? "waiting" : projection.state;
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <section className={`${TIMING_PANEL} w-full p-0`}>
          <header className="px-3 py-1 text-xs font-semibold">{m.overlays_timing_relative_title()}</header>
          {projection.rows.map((row) => (
            <div key={row.key} className={`grid h-8 min-w-0 grid-cols-[2.5rem_minmax(0,1fr)_5rem] items-center gap-2 border-t border-app-border/60 px-2 text-xs ${row.isPlayer ? "bg-app-accent/15 text-app-accent" : "text-app-text-secondary"}`}>
              <span className="tabular-nums">{row.position ?? "—"}</span>
              <span className="truncate">{rowLabel(row)}</span>
              <span className="text-right tabular-nums">{row.isPlayer ? "" : `${formatSignedSeconds(row.gapS)}${row.gapS === undefined ? "" : "s"}`}</span>
            </div>
          ))}
        </section>
      )}
    </TimingWidgetFrame>
  );
}
