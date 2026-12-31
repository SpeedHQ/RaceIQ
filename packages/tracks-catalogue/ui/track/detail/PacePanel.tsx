import { useMemo, useState, type ReactNode } from "react";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { InfoTooltip } from "@raceiq/client-ui/InfoTooltip";
import { Button } from "@raceiq/client-ui/button";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { ConsistencyCard } from "./ConsistencyCard";
import type { TrackLap } from "../../../contracts/laps";
import { rangeBandGradient } from "./helpers";
import { summariseConsistency } from "@raceiq/shared/racing/sessions/dashboard";
import { buildPaceStats, paceTrend, rollingMedian, sessionDeviations, type PaceTrend } from "./pace-stats";

const RECORD = "var(--lap-record)";
const IMPROVED = "var(--lap-pace-on-target)";
const REGRESSED = "var(--lap-pace-off-target)";
const PANEL = "rounded-app-card bg-app-card px-[22px] pt-5 pb-[22px]";
const LABEL = "text-app-heading font-semibold text-app-text";
const SCOPE = "text-app-compact text-app-text-dim";
const EMPTY = "—";

export function signedSeconds(seconds: number): string {
  return `${seconds < 0 ? "−" : "+"}${Math.abs(seconds).toFixed(3)}`;
}

const CHART_W = 600;
const CHART_H = 160;
const CHART_PAD = 10;
const MEDIAN_WINDOW = 10;

type PaceGrouping = "laps" | "sessions";

interface PacePoint {
  key: string | number;
  time: number;
  median: number;
  label: string;
}

function PaceChart({ points, laps, grouping }: { points: PacePoint[]; laps: TrackLap[]; grouping: PaceGrouping }) {
  const [hovered, setHovered] = useState<number | null>(null);
  const medians = points.map((point) => point.median);
  let fastest = Infinity;
  const runningBest = points.map((point) => (fastest = Math.min(fastest, point.time)));
  const sorted = laps.map((lap) => lap.lapTime).sort((a, b) => a - b);
  const low = sorted[0];
  const p95 = percentile(sorted, 0.95);
  // Outliers beyond p95 (spins, traffic) would flatten the field; they are left off the plot.
  const high = Math.max(p95, ...medians);
  const range = high - low || 1;
  const step = CHART_W / points.length;
  const x = (index: number) => (index + 0.5) * step;
  const y = (time: number) => CHART_H - CHART_PAD - ((time - low) / range) * (CHART_H - CHART_PAD * 2);
  const line = (values: number[]) => values.map((value, index) => `${x(index)},${y(value)}`).join(" ");
  const dot = { strokeLinecap: "round", vectorEffect: "non-scaling-stroke" } as const;
  const hoveredPoint = hovered == null ? null : points[hovered];
  const ticks = [high, low + range * 2 / 3, low + range / 3, low];
  return (
    <div className="flex gap-2">
      <div className="relative h-40 w-14 shrink-0 text-app-compact tabular-nums text-app-text-dim" aria-hidden="true" data-testid="pace-chart-y-axis">
        {ticks.map((tick, index) => (
          <span key={index} className="absolute right-0 -translate-y-1/2" style={{ top: `${(y(tick) / CHART_H) * 100}%` }}>
            {formatLapTime(tick)}
          </span>
        ))}
      </div>
      <div
        className="relative min-w-0 flex-1 cursor-crosshair"
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          setHovered(Math.min(points.length - 1, Math.max(0, Math.floor(((event.clientX - bounds.left) / bounds.width) * points.length))));
        }}
        onPointerLeave={() => setHovered(null)}
      >
        <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" className="h-40 w-full" role="img" aria-label={m.trackdetail_pace_over_time()} data-testid="pace-chart">
          {ticks.map((tick, index) => (
            <line key={index} x1={0} x2={CHART_W} y1={y(tick)} y2={y(tick)} stroke="var(--app-border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {hovered != null && (
            <line x1={x(hovered)} x2={x(hovered)} y1={0} y2={CHART_H} stroke="var(--app-text-secondary)" strokeWidth={1} vectorEffect="non-scaling-stroke" data-testid="pace-chart-cursor" />
          )}
          {points.map((point, index) => (
            <g key={point.key} data-testid={grouping === "laps" ? "pace-chart-lap" : "pace-chart-session"}>
              {point.time <= high && (
                <line x1={x(index)} x2={x(index)} y1={y(point.time)} y2={y(point.time)} stroke={point.time === runningBest[index] ? RECORD : "var(--app-text)"} strokeOpacity={point.time === runningBest[index] || index === hovered ? 1 : 0.35} strokeWidth={index === hovered ? 7 : 4} {...dot} />
              )}
            </g>
          ))}
          <polyline points={line(medians)} fill="none" stroke="var(--app-text-secondary)" strokeWidth={1} strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />
          <line x1={0} x2={CHART_W} y1={y(p95)} y2={y(p95)} stroke={REGRESSED} strokeOpacity={0.7} strokeWidth={1} strokeDasharray="6 3" vectorEffect="non-scaling-stroke" data-testid="pace-chart-p95" />
          <polyline points={line(runningBest)} fill="none" stroke={RECORD} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {hoveredPoint && hovered != null && (
          <div
            className="pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-md border border-app-border bg-app-surface-alt px-2 py-1 text-app-compact shadow-lg"
            style={hovered < points.length / 2 ? { left: `calc(${((hovered + 0.5) / points.length) * 100}% + 8px)` } : { right: `calc(${(1 - (hovered + 0.5) / points.length) * 100}% + 8px)` }}
            data-testid="pace-chart-tooltip"
          >
            <div className="text-app-text-dim">{hoveredPoint.label}</div>
            <div className="tabular-nums" style={{ color: hoveredPoint.time === runningBest[hovered] ? RECORD : undefined }}>
              {formatLapTime(hoveredPoint.time)} <span className="text-app-text-dim">{signedSeconds(hoveredPoint.time - low)}</span>
            </div>
            <div className="text-app-text-dim">
              {m.track_detail_median()} <span className="tabular-nums text-app-text">{formatLapTime(hoveredPoint.median)}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TrendTile({ label, tooltip, trend, format, testId }: { label: string; tooltip?: string; trend: PaceTrend | null; format: (value: number) => string; testId: string }) {
  const series = trend?.series ?? [];
  const low = Math.min(...series);
  const range = Math.max(...series) - low || 1;
  const points = series.map((value, index) => `${(index / (series.length - 1)) * 100},${22 - ((value - low) / range) * 20}`).join(" ");
  return (
    <div className="flex min-w-0 flex-col gap-1" data-testid={testId}>
      <div className="flex items-center gap-1 text-app-label text-app-text-muted">
        {label}
        {tooltip && <InfoTooltip width="xs">{tooltip}</InfoTooltip>}
      </div>
      <div className="text-app-subtext tabular-nums text-app-text">{trend ? format(trend.overall) : EMPTY}</div>
      <div className="truncate text-app-compact text-app-text-dim">
        {trend?.change != null ? (
          <>
            <span className="tabular-nums" style={{ color: trend.change < 0 ? IMPROVED : trend.change > 0 ? REGRESSED : undefined }}>
              {signedSeconds(trend.change)}
            </span>{" "}
            {m.trackdetail_vs_first_session()}
          </>
        ) : (
          <span>{m.track_detail_last_100()}</span>
        )}
      </div>
      <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="h-6 w-full" aria-hidden="true">
        {trend?.change != null && (
          <polyline points={points} fill="none" stroke="var(--app-text-secondary)" strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        )}
      </svg>
    </div>
  );
}

function percentile(sorted: number[], fraction: number): number {
  return sorted[Math.floor((sorted.length - 1) * fraction)];
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function RangeBar({ min, max, med, p25, p75, height }: { min: number; max: number; med: number; p25: number; p75: number; height: string }) {
  const range = max - min || 1;
  const pct = (value: number) => ((value - min) / range) * 100;
  return (
    <div className={`relative ${height} overflow-visible rounded-full bg-app-surface-alt`}>
      <div className="absolute inset-0 rounded-full" style={{ background: rangeBandGradient(pct(p25), pct(p75), 8, 25, 65) }} />
      <div className="absolute top-1/2 h-3 w-2 -translate-y-1/2 rounded-sm shadow" style={{ left: `calc(${pct(med)}% - 4px)`, background: "var(--app-text)", opacity: 0.8 }} />
    </div>
  );
}

function LapSpreadPanels({ laps, sectorCount, leading }: { laps: TrackLap[]; sectorCount: number; leading: ReactNode }) {
  const times = laps.map((lap) => lap.lapTime).sort((a, b) => a - b);
  const hasLaps = times.length > 0;
  const minT = times[0];
  const maxT = times[times.length - 1];
  const medT = hasLaps ? median(times) : 0;
  const p25 = percentile(times, 0.25);
  const p75 = percentile(times, 0.75);
  const lapsWithSectors = laps.filter((lap) => sectorCount >= 2 && lap.sectorTimes?.length === sectorCount && lap.sectorTimes.every((time) => time > 0));
  const sectorStats = lapsWithSectors.length === 0
    ? []
    : Array.from({ length: sectorCount }, (_, index) => {
        const values = lapsWithSectors.map((lap) => lap.sectorTimes![index]).sort((a, b) => a - b);
        return { label: `S${index + 1}`, min: values[0], max: values[values.length - 1], med: median(values), p25: percentile(values, 0.25), p75: percentile(values, 0.75) };
      });
  const maxSectorRange = Math.max(...sectorStats.map((sector) => sector.max - sector.min));
  const byLapNumber = new Map<number, { best: number; count: number }>();
  for (const lap of laps) {
    const entry = byLapNumber.get(lap.lapNumber);
    if (!entry) byLapNumber.set(lap.lapNumber, { best: lap.lapTime, count: 1 });
    else {
      entry.count++;
      entry.best = Math.min(entry.best, lap.lapTime);
    }
  }
  const lapNumbers = [...byLapNumber.entries()]
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 10)
    .map(([lapNumber, entry]) => ({ lapNumber, ...entry }))
    .sort((a, b) => a.lapNumber - b.lapNumber);
  const lapNumberBest = Math.min(...lapNumbers.map((entry) => entry.best));
  const lapNumberRange = Math.max(...lapNumbers.map((entry) => entry.best)) - lapNumberBest || 1;
  const panelHeader = (label: string, caption: string) => (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between gap-2">
        <div className={LABEL}>{label}</div>
        <div className={SCOPE}>{m.track_detail_last_100()}</div>
      </div>
      <div className="text-app-compact text-app-text-dim">{caption}</div>
    </div>
  );
  return (
    <div className="-mb-[14px] columns-1 gap-[14px] *:mb-[14px] *:break-inside-avoid @2xl/workspace:columns-2 @[84rem]/workspace:sticky @[84rem]/workspace:top-(--lap-toolbar-height) @[84rem]/workspace:col-start-1 @[84rem]/workspace:row-span-2 @[84rem]/workspace:row-start-1 @[84rem]/workspace:mb-0 @[84rem]/workspace:flex @[84rem]/workspace:max-h-[calc(100cqh-var(--lap-toolbar-height))] @[84rem]/workspace:flex-col @[84rem]/workspace:self-start @[84rem]/workspace:overflow-y-auto @[84rem]/workspace:rounded-app-card @[84rem]/workspace:*:mb-0 @[84rem]/workspace:*:shrink-0">
      {leading}
      <div className={`${PANEL} flex min-w-0 flex-col gap-2`} data-testid="pace-distribution">
        {panelHeader(m.trackdetail_lap_spread(), m.trackdetail_lap_spread_caption())}
        {hasLaps ? <RangeBar min={minT} max={maxT} med={medT} p25={p25} p75={p75} height="h-2" /> : <div className="h-2 rounded-full bg-app-surface-alt" />}
        <div className="flex items-center justify-between text-app-detail tabular-nums">
          <span style={{ color: hasLaps ? RECORD : undefined }}>{hasLaps ? formatLapTime(minT) : EMPTY}</span>
          <span className="text-app-text-dim" data-testid="pace-distribution-worst">{hasLaps ? formatLapTime(maxT) : EMPTY}</span>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-app-border pt-2 text-app-compact text-app-text-dim">
          <span className="flex items-center gap-1">
            <span className="inline-block h-1.5 w-2.5 rounded-sm" style={{ background: IMPROVED, opacity: 0.7 }} />
            {m.track_detail_typical_range()}
          </span>
          <span className="tabular-nums text-app-text" data-testid="pace-distribution-typical">{hasLaps ? `${formatLapTime(p25)} – ${formatLapTime(p75)}` : EMPTY}</span>
        </div>
      </div>
      <div className={`${PANEL} flex min-w-0 flex-col gap-2`} data-testid="pace-sector-ranges">
        {panelHeader(m.trackdetail_sector_spread(), m.trackdetail_sector_spread_caption())}
        {sectorStats.length === 0 && <div className="text-app-detail text-app-text-dim">{EMPTY}</div>}
        {sectorStats.map((sector) => (
          <div key={sector.label} className="flex flex-col gap-0.5">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <span className="flex items-center gap-1.5 text-app-label text-app-text-dim">
                {sector.label}
                {sectorStats.length > 1 && sector.max - sector.min === maxSectorRange && (
                  <InfoTooltip width="xs">{m.trackdetail_most_variance_tooltip()}</InfoTooltip>
                )}
              </span>
              <div className="flex items-baseline gap-2 text-app-detail tabular-nums" data-testid={`pace-sector-${sector.label}`}>
                <span className="text-app-text-secondary">{formatLapTime(sector.med)}</span>
                <span style={{ color: REGRESSED }}>{signedSeconds(sector.med - sector.min)}</span>
              </div>
            </div>
            <RangeBar min={sector.min} max={sector.max} med={sector.med} p25={sector.p25} p75={sector.p75} height="h-1.5" />
          </div>
        ))}
      </div>
      <div className={`${PANEL} flex min-w-0 flex-col gap-1.5`} data-testid="pace-by-lap-number">
        {panelHeader(m.trackdetail_best_by_lap_number(), m.trackdetail_best_by_lap_number_caption())}
        {lapNumbers.length < 2 && <div className="text-app-detail text-app-text-dim">{EMPTY}</div>}
        {lapNumbers.length > 1 && lapNumbers.map((entry) => (
          <div key={entry.lapNumber} className="flex items-center gap-2">
            <span className="w-6 shrink-0 text-right text-app-label text-app-text-secondary">#{entry.lapNumber}</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-app-surface-alt">
              <div className="h-full rounded-full" style={{ width: `${100 - ((entry.best - lapNumberBest) / lapNumberRange) * 100}%`, background: "var(--app-accent)", opacity: 0.4 }} />
            </div>
            <span className="shrink-0 text-app-detail tabular-nums" style={{ color: entry.best === lapNumberBest ? RECORD : "var(--app-text)" }}>{formatLapTime(entry.best)}</span>
            <span className="shrink-0 text-app-compact text-app-text-secondary">×{entry.count}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PacePanel({ laps, sectorCount, freeRoamRuns, emptyMessage, onShowLaps, lapTable }: { laps: TrackLap[]; sectorCount: number; freeRoamRuns: boolean; emptyMessage: string; onShowLaps: (lapIds: number[]) => void; lapTable?: ReactNode }) {
  const [grouping, setGrouping] = useState<PaceGrouping>("laps");
  const stats = useMemo(() => buildPaceStats(laps, sectorCount, freeRoamRuns), [laps, sectorCount, freeRoamRuns]);
  const consistency = useMemo(() => summariseConsistency(sessionDeviations(stats?.sessions ?? [])), [stats]);
  const shortDate = (createdAt: string | null | undefined) =>
    createdAt ? parseUtcTimestamp(createdAt).toLocaleDateString([], { month: "short", day: "numeric" }) : m.trackdetail_no_session();
  const seconds = (value: number) => `${value.toFixed(3)}s`;
  const sessions = stats?.sessions ?? [];
  const lapMedians = stats && grouping === "laps" ? rollingMedian(stats.laps.map((lap) => lap.lapTime), MEDIAN_WINDOW) : [];
  const pacePoints: PacePoint[] = !stats
    ? []
    : grouping === "sessions"
      ? sessions.map((session) => ({ key: session.key, time: session.best, median: session.median, label: `${shortDate(session.createdAt)} · ${session.laps.length} ${m.label_laps()}` }))
      : stats.laps.map((lap, index) => ({ key: lap.lapId, time: lap.lapTime, median: lapMedians[index], label: `${shortDate(lap.createdAt)} · ${m.label_lap()} ${lap.lapNumber}` }));
  const theoretical = stats?.theoretical ?? null;
  const first = sessions[0];
  const latest = sessions[sessions.length - 1];
  const gained = sessions.length > 1 ? latest.best - first.best : null;
  const headline = [
    { key: "best", label: m.label_best(), value: stats ? formatLapTime(stats.best.lapTime) : EMPTY, color: stats ? RECORD : undefined },
    { key: "median", label: m.track_detail_median(), value: stats ? formatLapTime(stats.median) : EMPTY },
    ...(gained != null
      ? [
          { key: "since-first", label: m.trackdetail_since_first_session(), value: signedSeconds(gained), color: gained < 0 ? IMPROVED : gained > 0 ? REGRESSED : undefined },
          { key: "per-session", label: m.trackdetail_per_session(), value: signedSeconds(gained / (sessions.length - 1)) },
        ]
      : []),
  ];
  const tiles = [
    { key: "consistency", label: m.trackfocus_consistency(), tooltip: m.trackdetail_consistency_tooltip(), trend: paceTrend(sessions, (session) => session.spread, stats?.spread ?? null), format: seconds },
    { key: "left-on-table", label: m.trackdetail_left_on_table(), tooltip: m.trackdetail_left_on_table_tooltip(), trend: paceTrend(sessions, (session) => session.leftOnTable, theoretical?.gap ?? null), format: seconds },
  ];
  return (
    <div className="flex flex-col gap-[14px] @[84rem]/workspace:grid @[84rem]/workspace:grid-cols-[minmax(300px,372px)_minmax(0,1fr)] @[84rem]/workspace:grid-rows-[auto_1fr]" data-testid="pace-panel">
      <div className="grid gap-[14px] @3xl/workspace:grid-cols-2 @[84rem]/workspace:col-start-2 @[84rem]/workspace:grid-cols-[minmax(0,9fr)_minmax(0,5fr)]">
        <div className={`${PANEL} flex min-w-0 flex-col gap-3`}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <div className={LABEL}>{m.trackdetail_pace_over_time()}</div>
              <ToggleGroup03
                variant="pills"
                ariaLabel={m.trackdetail_pace_over_time()}
                value={grouping}
                onValueChange={(value) => setGrouping(value as PaceGrouping)}
                options={[
                  { value: "laps", label: m.label_laps() },
                  { value: "sessions", label: m.label_sessions() },
                ]}
              />
            </div>
            <div className={SCOPE} data-testid="pace-scope">
              {stats?.lapCount ?? 0} {m.label_laps()} · {sessions.length} {m.label_sessions()} · {m.track_detail_last_100()}
            </div>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {headline.map((item) => (
              <div key={item.key} data-testid={`pace-${item.key}`}>
                <div className="text-app-label text-app-text-dim">{item.label}</div>
                <div className="text-app-subtext tabular-nums" style={{ color: item.color }}>{item.value}</div>
              </div>
            ))}
          </div>
          {stats ? (
            <PaceChart points={pacePoints} laps={stats.laps} grouping={grouping} />
          ) : (
            <div className="flex h-40 items-center justify-center rounded-md border border-dashed border-app-border text-app-subtext text-app-text-dim" data-testid="pace-empty">
              {emptyMessage}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pl-16 text-app-compact text-app-text-dim">
            <span>{stats ? 1 : 0}</span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-3" style={{ background: RECORD }} />{m.label_best()}</span>
              <span className="flex items-center gap-1"><span className="inline-block w-3 border-t border-dashed border-app-text-secondary" />{m.track_detail_median()}</span>
              <span className="flex items-center gap-1"><span className="inline-block w-3 border-t border-dashed" style={{ borderColor: REGRESSED }} />{m.track_detail_p95()}</span>
            </span>
            <span>{pacePoints.length}</span>
          </div>
        </div>
        <div className="flex min-w-0" data-testid="pace-consistency-chart">
          <ConsistencyCard consistency={consistency} fill />
        </div>
      </div>
      <LapSpreadPanels
        laps={stats?.laps ?? []}
        sectorCount={sectorCount}
        leading={
        <div className={`${PANEL} flex min-w-0 flex-col gap-3`}>
          {(theoretical || !stats) && (
            <div className="flex flex-col gap-2" data-testid={theoretical ? "pace-theoretical" : undefined}>
              <div className="flex items-center justify-between gap-2">
                <div className={`${LABEL} flex items-center gap-1`}>
                  {m.recap_theoretical_best()}
                  <InfoTooltip width="xs">{m.trackdetail_theoretical_best_tooltip()}</InfoTooltip>
                </div>
                <div className={SCOPE}>{m.track_detail_last_100()}</div>
              </div>
              <div className="text-logbook-figure leading-[1.1] font-semibold tabular-nums" style={{ color: theoretical ? RECORD : undefined }} data-testid="pace-theoretical-total">
                <DotNumber value={theoretical ? formatLapTime(theoretical.total) : EMPTY} />
              </div>
              {theoretical && (
                <>
                  <div className="text-app-compact text-app-text-dim">
                    {m.trackdetail_gap_to_best()} <span className="tabular-nums text-app-text-secondary">{signedSeconds(-theoretical.gap)}</span>
                  </div>
                  <Button
                    type="button"
                    variant="app-ghost"
                    onClick={() => onShowLaps([...new Set(theoretical.sectors.map((sector) => sector.lap.lapId))])}
                    className="flex h-auto flex-col items-stretch gap-1 !rounded-[14px] !border-0 bg-app-card-raised px-[14px] py-3 font-normal hover:bg-app-surface-hover"
                    data-testid="pace-theoretical-laps"
                  >
                    {theoretical.sectors.map((sector, index) => (
                      <div key={`S${index + 1}`} className="flex items-baseline justify-between gap-2 text-app-label">
                        <span className="text-app-text-dim">S{index + 1}</span>
                        <span className="min-w-0 flex-1 truncate text-left text-app-compact text-app-text-dim">
                          {shortDate(sector.lap.createdAt)} · {m.label_lap()} {sector.lap.lapNumber}
                        </span>
                        <span className="tabular-nums text-app-text">{formatLapTime(sector.time)}</span>
                      </div>
                    ))}
                    <span className="text-left text-app-compact text-app-accent">{m.trackdetail_show_source_laps()}</span>
                  </Button>
                </>
              )}
            </div>
          )}
          {stats && (stats.carBests.length > 1 || !theoretical) && (
            <div className={`flex flex-col gap-1 ${theoretical ? "border-t border-app-border pt-2" : ""}`} data-testid="pace-by-car">
              <div className="flex items-center justify-between gap-2">
                <div className={LABEL}>{m.trackdetail_by_car()}</div>
                {!theoretical && <div className={SCOPE}>{m.track_detail_last_100()}</div>}
              </div>
              {stats.carBests.map((car) => (
                <div key={car.carId} className="flex items-baseline justify-between gap-2 text-app-label">
                  <span className="min-w-0 truncate text-app-text-secondary">{car.carName}</span>
                  <span className="tabular-nums text-app-text">{formatLapTime(car.best)}</span>
                </div>
              ))}
            </div>
          )}
          <div className="mt-auto grid grid-cols-2 gap-3 border-t border-app-border pt-3">
            {tiles.map((tile) => <TrendTile key={tile.key} testId={`pace-tile-${tile.key}`} label={tile.label} tooltip={tile.tooltip} trend={tile.trend} format={tile.format} />)}
          </div>
        </div>
        }
      />
      {lapTable && <div className="min-w-0 @[84rem]/workspace:col-start-2 @[84rem]/workspace:grid">{lapTable}</div>}
    </div>
  );
}
