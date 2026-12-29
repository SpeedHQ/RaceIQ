import { useMemo } from "react";
import type { LiveRiskLevel } from "@raceiq/shared/telemetry/live/gap-trend";
import { projectRelative, type RelativeProjection, type RelativeRow, trendOutcome, type RelativeTrend } from "../../lib/overlay-widgets/relative";
import type { WidgetStatus } from "../../lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";
import { relativeGapText } from "./widget-format";
import { m } from "@raceiq/client-platform/messages";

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

const RISK_DOT: Record<LiveRiskLevel, string> = {
  clean: "bg-[var(--risk-clean)]",
  low: "bg-[var(--risk-low)]",
  medium: "bg-[var(--risk-medium)]",
  high: "bg-[var(--risk-high)]",
};

function riskLabel(risk: LiveRiskLevel): string {
  switch (risk) {
    case "clean": return m.overlays_relative_risk_clean();
    case "low": return m.overlays_relative_risk_low();
    case "medium": return m.overlays_relative_risk_medium();
    case "high": return m.overlays_relative_risk_high();
  }
}

function RiskMarker({ risk }: { risk: LiveRiskLevel | null }) {
  if (!risk) return null;
  const label = riskLabel(risk);
  return <span role="img" aria-label={label} title={label} data-risk={risk} className={`inline-block size-2 shrink-0 rounded-full ${RISK_DOT[risk]}`} />;
}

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
  const columns = hasTrend ? "grid-cols-[1.5rem_minmax(0,1fr)_5rem_5.5rem]" : "grid-cols-[1.5rem_minmax(0,1fr)_5rem]";
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <section className={`${TIMING_PANEL} w-full p-0`}>
          <header className="flex h-8 items-center px-3.5 text-app-detail font-medium text-app-text-secondary">{m.overlays_timing_relative_title()}</header>
          {projection.rows.map((row) => (
            <div key={row.key} className={`grid h-8 min-w-0 ${columns} items-center gap-2 px-3.5 text-app-detail ${row.isPlayer ? "bg-app-selected text-app-accent" : "text-app-text"}`}>
              <span className="tabular-nums">{row.position ?? "—"}</span>
              <span className="flex min-w-0 items-center gap-1.5"><span className="truncate">{rowLabel(row)}</span><RiskMarker risk={row.risk} /></span>
              <span className="text-right tabular-nums">{relativeGapText(row.isPlayer, row.gapS)}</span>
              {hasTrend && <TrendMarker trend={row.trend} />}
            </div>
          ))}
        </section>
      )}
    </TimingWidgetFrame>
  );
}
