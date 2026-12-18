import { useMemo } from "react";
import { projectRelative, type RelativeProjection, type RelativeRow, trendOutcome, type RelativeTrend } from "@/lib/overlay-widgets/relative";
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

interface TrendView { outcome: "gaining" | "losing" | "stable"; text: string; label: string }

function trendView(trend: RelativeTrend): TrendView | undefined {
  const outcome = trendOutcome(trend);
  if (!outcome) return undefined;
  if (outcome === "stable") return { outcome, text: "—", label: m.overlays_relative_trend_stable() };
  const perLap = trend.closingSPerLap === null ? "" : m.overlays_relative_trend_per_lap({ value: Math.abs(trend.closingSPerLap).toFixed(1) });
  const verdict = outcome === "gaining" ? m.overlays_relative_trend_gaining() : m.overlays_relative_trend_losing();
  return { outcome, text: `${outcome === "gaining" ? "▲" : "▼"}${perLap ? ` ${perLap}` : ""}`, label: perLap ? `${verdict} ${perLap}` : verdict };
}

const TREND_TONE = { gaining: "text-status-success", losing: "text-status-warning", stable: "text-app-text-muted" } as const;

function TrendMarker({ trend }: { trend: RelativeTrend | undefined }) {
  const view = trend && trendView(trend);
  if (!view) return <span />;
  return <span role="img" aria-label={view.label} className={`whitespace-nowrap text-right tabular-nums ${TREND_TONE[view.outcome]}`}>{view.text}</span>;
}

export function RelativeWidget({ unit }: { unit: "metric" | "imperial" }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<RelativeProjection | undefined>(
    () => feed.schema && feed.frame ? projectRelative(feed.schema, feed.frame) : undefined,
    [feed.schema, feed.frame],
  );
  const status: WidgetStatus = feed.status !== "live" ? feed.status : !projection || projection.state === "waiting" ? "waiting" : projection.state;
  const hasTrend = projection?.state === "live" && projection.rows.some((row) => row.trend && trendView(row.trend));
  const columns = hasTrend ? "grid-cols-[2.5rem_minmax(0,1fr)_5rem_5.5rem]" : "grid-cols-[2.5rem_minmax(0,1fr)_5rem]";
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <section className={`${TIMING_PANEL} w-full p-0`}>
          <header className="px-3 py-1 text-xs font-semibold">{m.overlays_timing_relative_title()}</header>
          {projection.rows.map((row) => (
            <div key={row.key} className={`grid h-8 min-w-0 ${columns} items-center gap-2 border-t border-app-border/60 px-2 text-xs ${row.isPlayer ? "bg-app-accent/15 text-app-accent" : "text-app-text-secondary"}`}>
              <span className="tabular-nums">{row.position ?? "—"}</span>
              <span className="truncate">{rowLabel(row)}</span>
              <span className="text-right tabular-nums">{row.isPlayer ? "" : `${formatSignedSeconds(row.gapS)}${row.gapS === undefined ? "" : "s"}`}</span>
              {hasTrend && <TrendMarker trend={row.trend} />}
            </div>
          ))}
        </section>
      )}
    </TimingWidgetFrame>
  );
}
