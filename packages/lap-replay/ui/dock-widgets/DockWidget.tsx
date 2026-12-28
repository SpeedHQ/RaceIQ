import { useMemo } from "react";
import { m } from "@raceiq/client-platform/messages";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { deltaRate, windowIndexAt, type AnalyticsWindow, type WindowStats } from "../spectate-analytics";
import type { ReplaySession, SpectateSegment, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { analyticsWidgetTitles, type AnalyticsWidget } from "./catalog";
import { ScopeHeading, WIDGET_ROOT } from "./charts";
import { analyticsGroups, rowValue, type Group, type Units } from "./analytics-groups";
import { ComparisonLegend, DeltaGroup, LiveStatRow, StatGroup, Subheading, type LapPair, type LapStats } from "./AnalyticsRows";
import { liveRows } from "./live-rows";
import { liveReading, runningWindowStats } from "./readings";
import { cursorDistances, useLapAnalytics } from "./useLapAnalytics";

type LapAnalyticsPair = Omit<ReturnType<typeof useLapAnalytics>, "windows">;

/** Lap-wide maxima so a bar shows where this section sits against the rest of the lap, not just against the other lap. */
function groupScales(groups: readonly Group[], all: readonly WindowStats[]) {
  const result = new Map<string, number>();
  for (const group of groups) {
    if (group.colors) {
      result.set(group.id, Math.max(0, ...all.map((stats) => group.rows.reduce((sum, row) => sum + Math.max(0, rowValue(stats, row) ?? 0), 0))));
      continue;
    }
    for (const row of group.rows) result.set(row.id, row.max ?? Math.max(0, ...all.map((stats) => Math.abs(rowValue(stats, row) ?? 0))));
  }
  return result;
}

/** A row is drawn whenever either lap recorded it anywhere, with "—" where the section has no value, so a docked widget keeps one height as the cursor moves between sections. */
function recordedGroups(groups: readonly Group[], widget: AnalyticsWidget, all: readonly WindowStats[]) {
  return groups.filter((group) => group.id === widget)
    .map((group) => ({ ...group, rows: group.rows.filter((row) => all.some((stats) => rowValue(stats, row) !== null)) }))
    .filter((group) => group.rows.length > 0);
}

function lapStatsAt(analytics: LapAnalyticsPair["a"], index: number, distance: number | null): LapStats {
  return { running: runningWindowStats(analytics, index, distance), section: analytics.stats[index], live: liveReading(analytics, index, distance) };
}

/** What the lap reads now, then the section so far. */
function SectionStats({ widget, units, a, b, laps }: LapAnalyticsPair & { widget: AnalyticsWidget; units: Units; laps: LapPair }) {
  const groups = useMemo(() => analyticsGroups(units), [units]);
  const { scales, visible } = useMemo(() => {
    const all = b ? [...a.stats, ...b.stats] : a.stats;
    return { scales: groupScales(groups, all), visible: recordedGroups(groups, widget, all) };
  }, [groups, widget, a, b]);
  return <>
    {laps.b && <ComparisonLegend />}
    <div className="flex min-h-0 flex-1 flex-col">
      <div data-analytics-live className="contents">
        <Subheading>{m.spectate_analytics_now()}</Subheading>
        {liveRows(widget, units).map((row) => <LiveStatRow key={row.id} row={row} laps={laps} />)}
      </div>
      {visible.length > 0 && <Subheading>{m.spectate_analytics_so_far()}</Subheading>}
      {visible.map((group) => <StatGroup key={group.id} widget={widget} group={group} scales={scales} laps={laps} />)}
    </div>
  </>;
}

function SectionDelta({ pair, a, b, window, index, cursor }: LapAnalyticsPair & { pair: ReplaySession; window: AnalyticsWindow | undefined; index: number; cursor: number | null }) {
  const { traces, timeDelta } = pair.comparison;
  if (!traces?.distance.length || !timeDelta) return <p role="status" className="pt-1 text-app-text-muted">{m.spectate_dock_no_data()}</p>;
  const timeA = a.stats[index]?.time ?? null, timeB = b?.stats[index]?.time ?? null;
  return <DeltaGroup windowLabel={window?.name ? m.spectate_analytics_this_section() : m.label_lap()}
    window={timeA === null || timeB === null ? null : timeA - timeB} rate={deltaRate(traces.distance, timeDelta, cursor)} />;
}

function scopeName(window: AnalyticsWindow | undefined) {
  return window ? window.name || m.label_lap() : m.spectate_analytics_outside();
}

/** One widget (a single group, or the time delta) for its own dock panel. */
export function DockWidget({ pair, segments, snapshot, widget }: { pair: ReplaySession; segments: readonly SpectateSegment[]; snapshot: SpectateSnapshot; widget: AnalyticsWidget }) {
  const units = useUnits(pair.gameId);
  const { windows, a, b } = useLapAnalytics(pair, segments);
  const { cursor, distanceA, distanceB } = cursorDistances(snapshot, a, b);
  const index = windowIndexAt(windows, distanceA);
  const window = windows[index];
  return (
    <section data-spectate-analytics data-analytics-widget={widget} data-analytics-window={window?.name ?? ""} aria-label={analyticsWidgetTitles(m)[widget]} className={WIDGET_ROOT}>
      <ScopeHeading scope={scopeName(window)} />
      {widget === "delta"
        ? <div className="flex min-h-0 flex-1 flex-col"><SectionDelta pair={pair} a={a} b={b} window={window} index={index} cursor={cursor} /></div>
        : <SectionStats widget={widget} units={units} a={a} b={b} laps={{ a: lapStatsAt(a, index, distanceA), b: b && lapStatsAt(b, index, distanceB) }} />}
    </section>
  );
}
