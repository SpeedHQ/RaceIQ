import { useMemo, useState } from "react";
import { useTracksCatalogueHost } from "../../host";
import type { TrackLap } from "../../../contracts/laps";
import { rangeBandGradient } from "./helpers";
import { buildPaceStats, paceTrend, rollingMedian, type PaceTrend } from "./pace-stats";

const RECORD = "var(--lap-record)";
const IMPROVED = "var(--lap-pace-on-target)";
const REGRESSED = "var(--lap-pace-off-target)";
const PANEL = "rounded-lg border border-app-border bg-app-bg p-3";
const LABEL = "text-app-label uppercase tracking-wider text-app-text-muted";

export function signedSeconds(seconds: number): string {
  return `${seconds < 0 ? "−" : "+"}${Math.abs(seconds).toFixed(3)}`;
}

const CHART_W = 600;
const CHART_H = 160;
const CHART_PAD = 10;
const MEDIAN_WINDOW = 10;

function PaceChart({ laps, dateLabel }: { laps: TrackLap[]; dateLabel: (createdAt: string | null | undefined) => string }) {
  const { formatLapTime, m } = useTracksCatalogueHost();
  const [hovered, setHovered] = useState<number | null>(null);
  const times = laps.map((lap) => lap.lapTime);
  const medians = rollingMedian(times, MEDIAN_WINDOW);
  let fastest = Infinity;
  const runningBest = times.map((time) => (fastest = Math.min(fastest, time)));
  const sorted = [...times].sort((a, b) => a - b);
  const low = sorted[0];
  const p95 = percentile(sorted, 0.95);
  // Outliers beyond p95 (spins, traffic) would flatten the field; they are left off the plot.
  const high = Math.max(p95, ...medians);
  const range = high - low || 1;
  const step = CHART_W / laps.length;
  const x = (index: number) => (index + 0.5) * step;
  const y = (time: number) => CHART_H - CHART_PAD - ((time - low) / range) * (CHART_H - CHART_PAD * 2);
  const line = (values: number[]) => values.map((value, index) => `${x(index)},${y(value)}`).join(" ");
  const dot = { strokeLinecap: "round", vectorEffect: "non-scaling-stroke" } as const;
  const hoveredLap = hovered == null ? null : laps[hovered];
  const ticks = [high, low + range * 2 / 3, low + range / 3, low];
  return (
    <div className="flex gap-2">
      <div className="relative h-40 w-14 shrink-0 font-mono text-app-compact tabular-nums text-app-text-dim" aria-hidden="true" data-testid="pace-chart-y-axis">
        {ticks.map((tick) => (
          <span key={tick} className="absolute right-0 -translate-y-1/2" style={{ top: `${(y(tick) / CHART_H) * 100}%` }}>
            {formatLapTime(tick)}
          </span>
        ))}
      </div>
      <div
        className="relative min-w-0 flex-1 cursor-crosshair"
        onPointerMove={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          setHovered(Math.min(laps.length - 1, Math.max(0, Math.floor(((event.clientX - bounds.left) / bounds.width) * laps.length))));
        }}
        onPointerLeave={() => setHovered(null)}
      >
        <svg viewBox={`0 0 ${CHART_W} ${CHART_H}`} preserveAspectRatio="none" className="h-40 w-full" role="img" aria-label={m.trackdetail_pace_over_time()} data-testid="pace-chart">
          {ticks.map((tick) => (
            <line key={tick} x1={0} x2={CHART_W} y1={y(tick)} y2={y(tick)} stroke="var(--app-border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          ))}
          {hovered != null && (
            <line x1={x(hovered)} x2={x(hovered)} y1={0} y2={CHART_H} stroke="var(--app-text-secondary)" strokeWidth={1} vectorEffect="non-scaling-stroke" data-testid="pace-chart-cursor" />
          )}
          {laps.map((lap, index) => (
            <g key={lap.lapId} data-testid="pace-chart-lap">
              {lap.lapTime <= high && (
                <line x1={x(index)} x2={x(index)} y1={y(lap.lapTime)} y2={y(lap.lapTime)} stroke={lap.lapTime === runningBest[index] ? RECORD : "var(--app-text)"} strokeOpacity={lap.lapTime === runningBest[index] || index === hovered ? 1 : 0.35} strokeWidth={index === hovered ? 7 : 4} {...dot} />
              )}
            </g>
          ))}
          <polyline points={line(medians)} fill="none" stroke="var(--app-text-secondary)" strokeWidth={1} strokeDasharray="3 2" vectorEffect="non-scaling-stroke" />
          <line x1={0} x2={CHART_W} y1={y(p95)} y2={y(p95)} stroke={REGRESSED} strokeOpacity={0.7} strokeWidth={1} strokeDasharray="6 3" vectorEffect="non-scaling-stroke" data-testid="pace-chart-p95" />
          <polyline points={line(runningBest)} fill="none" stroke={RECORD} strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </svg>
        {hoveredLap && hovered != null && (
          <div
            className="pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-md border border-app-border bg-app-surface-alt px-2 py-1 text-app-compact shadow-lg"
            style={hovered < laps.length / 2 ? { left: `calc(${((hovered + 0.5) / laps.length) * 100}% + 8px)` } : { right: `calc(${(1 - (hovered + 0.5) / laps.length) * 100}% + 8px)` }}
            data-testid="pace-chart-tooltip"
          >
            <div className="text-app-text-dim">{dateLabel(hoveredLap.createdAt)} · {m.label_lap()} {hoveredLap.lapNumber}</div>
            <div className="font-mono tabular-nums" style={{ color: hoveredLap.lapTime === runningBest[hovered] ? RECORD : undefined }}>
              {formatLapTime(hoveredLap.lapTime)} <span className="text-app-text-dim">{signedSeconds(hoveredLap.lapTime - sorted[0])}</span>
            </div>
            <div className="text-app-text-dim">
              {m.track_detail_median()} <span className="font-mono tabular-nums text-app-text">{formatLapTime(medians[hovered])}</span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TrendTile({ label, tooltip, trend, format, testId }: { label: string; tooltip?: string; trend: PaceTrend; format: (value: number) => string; testId: string }) {
  const { InfoTooltip, m } = useTracksCatalogueHost();
  const low = Math.min(...trend.series);
  const range = Math.max(...trend.series) - low || 1;
  const points = trend.series.map((value, index) => `${(index / (trend.series.length - 1)) * 100},${22 - ((value - low) / range) * 20}`).join(" ");
  return (
    <div className={`${PANEL} flex min-w-0 flex-col gap-1`} data-testid={testId}>
      <div className={`${LABEL} flex items-center gap-1`}>
        {label}
        {tooltip && <InfoTooltip width="xs">{tooltip}</InfoTooltip>}
      </div>
      <div className="font-mono text-app-subtext tabular-nums text-app-text">{format(trend.latest)}</div>
      {trend.change != null && (
        <>
          <div className="text-app-compact text-app-text-dim">
            <span className="font-mono tabular-nums" style={{ color: trend.change < 0 ? IMPROVED : trend.change > 0 ? REGRESSED : undefined }}>
              {signedSeconds(trend.change)}
            </span>{" "}
            {m.trackdetail_vs_previous_session()}
          </div>
          <svg viewBox="0 0 100 24" preserveAspectRatio="none" className="h-6 w-full" aria-hidden="true">
            <polyline points={points} fill="none" stroke="var(--app-text-secondary)" strokeWidth={1.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          </svg>
        </>
      )}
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

function LapSpreadPanels({ laps, sectorCount }: { laps: TrackLap[]; sectorCount: number }) {
  const { InfoTooltip, formatLapTime, m } = useTracksCatalogueHost();
  const times = laps.map((lap) => lap.lapTime).sort((a, b) => a - b);
  const minT = times[0];
  const maxT = times[times.length - 1];
  const medT = median(times);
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
  return (
    <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(16rem, 1fr))" }}>
      <div className={`${PANEL} flex min-w-0 flex-col gap-2`} data-testid="pace-distribution">
        <div className="flex items-center justify-between gap-2">
          <div className={LABEL}>{m.track_detail_stats()}</div>
          <div className="font-mono text-app-compact text-app-text-dim">{m.track_detail_last_100()}</div>
        </div>
        <RangeBar min={minT} max={maxT} med={medT} p25={p25} p75={p75} height="h-2" />
        <div className="flex items-center justify-between font-mono text-app-detail tabular-nums">
          <span style={{ color: RECORD }}>{formatLapTime(minT)}</span>
          <span className="text-app-text-dim" data-testid="pace-distribution-worst">{formatLapTime(maxT)}</span>
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-app-border pt-2 text-app-compact text-app-text-dim">
          <span className="flex items-center gap-1">
            <span className="inline-block h-1.5 w-2.5 rounded-sm" style={{ background: IMPROVED, opacity: 0.7 }} />
            {m.track_detail_typical_range()}
          </span>
          <span className="font-mono tabular-nums text-app-text" data-testid="pace-distribution-typical">{formatLapTime(p25)} – {formatLapTime(p75)}</span>
        </div>
      </div>
      {sectorStats.length > 0 && (
        <div className={`${PANEL} flex min-w-0 flex-col gap-2`} data-testid="pace-sector-ranges">
          <div className={LABEL}>{m.trackdetail_sectors()}</div>
          {sectorStats.map((sector) => (
            <div key={sector.label} className="flex flex-col gap-0.5">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="flex items-center gap-1.5 text-app-label text-app-text-dim">
                  {sector.label}
                  {sectorStats.length > 1 && sector.max - sector.min === maxSectorRange && (
                    <InfoTooltip width="xs">{m.trackdetail_most_variance_tooltip()}</InfoTooltip>
                  )}
                </span>
                <div className="flex items-baseline gap-2 font-mono text-app-detail tabular-nums" data-testid={`pace-sector-${sector.label}`}>
                  <span className="text-app-text-secondary">{formatLapTime(sector.med)}</span>
                  <span style={{ color: REGRESSED }}>{signedSeconds(sector.med - sector.min)}</span>
                </div>
              </div>
              <RangeBar min={sector.min} max={sector.max} med={sector.med} p25={sector.p25} p75={sector.p75} height="h-1.5" />
            </div>
          ))}
        </div>
      )}
      {lapNumbers.length > 1 && (
        <div className={`${PANEL} flex min-w-0 flex-col gap-1.5`} data-testid="pace-by-lap-number">
          <div className={LABEL}>{m.trackdetail_by_lap_num()}</div>
          {lapNumbers.map((entry) => (
            <div key={entry.lapNumber} className="flex items-center gap-2">
              <span className="w-6 shrink-0 text-right font-mono text-app-label text-app-text-secondary">#{entry.lapNumber}</span>
              <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-app-surface-alt">
                <div className="h-full rounded-full" style={{ width: `${100 - ((entry.best - lapNumberBest) / lapNumberRange) * 100}%`, background: "var(--app-accent)", opacity: 0.4 }} />
              </div>
              <span className="shrink-0 font-mono text-app-detail tabular-nums" style={{ color: entry.best === lapNumberBest ? RECORD : "var(--app-text)" }}>{formatLapTime(entry.best)}</span>
              <span className="shrink-0 text-app-compact text-app-text-secondary">×{entry.count}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function PacePanel({ laps, sectorCount }: { laps: TrackLap[]; sectorCount: number }) {
  const { InfoTooltip, formatLapTime, m, parseUtcTimestamp } = useTracksCatalogueHost();
  const stats = useMemo(() => buildPaceStats(laps, sectorCount), [laps, sectorCount]);
  if (!stats) {
    return <div className={`${PANEL} py-6 text-center text-app-subtext text-app-text-dim`}>{m.track_detail_no_laps_recorded()}</div>;
  }
  const shortDate = (createdAt: string | null | undefined) =>
    createdAt ? parseUtcTimestamp(createdAt).toLocaleDateString([], { month: "short", day: "numeric" }) : m.trackdetail_no_session();
  const seconds = (value: number) => `${value.toFixed(3)}s`;
  const { sessions, theoretical } = stats;
  const first = sessions[0];
  const latest = sessions[sessions.length - 1];
  const gained = sessions.length > 1 ? latest.best - first.best : null;
  const headline = [
    { key: "best", label: m.label_best(), value: formatLapTime(stats.best.lapTime), color: RECORD },
    { key: "median", label: m.trackdetail_median_last_session(), value: formatLapTime(latest.median) },
    ...(gained != null
      ? [
          { key: "since-first", label: m.trackdetail_since_first_session(), value: signedSeconds(gained), color: gained < 0 ? IMPROVED : gained > 0 ? REGRESSED : undefined },
          { key: "per-session", label: m.trackdetail_per_session(), value: signedSeconds(gained / (sessions.length - 1)) },
        ]
      : []),
  ];
  const tiles = [
    { key: "consistency", label: m.trackfocus_consistency(), tooltip: m.trackdetail_consistency_tooltip(), trend: paceTrend(sessions, (session) => session.spread), format: seconds },
    { key: "left-on-table", label: m.trackdetail_left_on_table(), tooltip: m.trackdetail_left_on_table_tooltip(), trend: paceTrend(sessions, (session) => session.leftOnTable), format: seconds },
  ];
  return (
    <div className="flex flex-col gap-3" data-testid="pace-panel">
      <div className="grid gap-3 @3xl/workspace:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className={`${PANEL} flex min-w-0 flex-col gap-3`}>
          <div className="flex items-center justify-between gap-2">
            <div className={LABEL}>{m.trackdetail_pace_over_time()}</div>
            <div className="font-mono text-app-compact text-app-text-dim" data-testid="pace-scope">
              {stats.lapCount} {m.label_laps()} · {sessions.length} {m.label_sessions()} · {m.track_detail_last_100()}
            </div>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {headline.map((item) => (
              <div key={item.key} data-testid={`pace-${item.key}`}>
                <div className="text-app-label text-app-text-dim">{item.label}</div>
                <div className="font-mono text-app-subtext tabular-nums" style={{ color: item.color }}>{item.value}</div>
              </div>
            ))}
          </div>
          <PaceChart laps={stats.laps} dateLabel={shortDate} />
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pl-16 text-app-compact text-app-text-dim">
            <span className="font-mono">1</span>
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="flex items-center gap-1"><span className="inline-block h-0.5 w-3" style={{ background: RECORD }} />{m.label_best()}</span>
              <span className="flex items-center gap-1"><span className="inline-block w-3 border-t border-dashed border-app-text-secondary" />{m.track_detail_median()}</span>
              <span className="flex items-center gap-1"><span className="inline-block w-3 border-t border-dashed" style={{ borderColor: REGRESSED }} />{m.track_detail_p95()}</span>
            </span>
            <span className="font-mono">{stats.lapCount}</span>
          </div>
        </div>
        <div className={`${PANEL} flex min-w-0 flex-col gap-3`}>
          {theoretical && (
            <div className="flex flex-col gap-2" data-testid="pace-theoretical">
              <div className={`${LABEL} flex items-center gap-1`}>
                {m.recap_theoretical_best()}
                <InfoTooltip width="xs">{m.trackdetail_theoretical_best_tooltip()}</InfoTooltip>
              </div>
              <div className="font-mono text-xl tabular-nums" style={{ color: RECORD }} data-testid="pace-theoretical-total">{formatLapTime(theoretical.total)}</div>
              <div className="text-app-compact text-app-text-dim">
                {m.trackdetail_gap_to_best()} <span className="font-mono tabular-nums text-app-text-secondary">{signedSeconds(-theoretical.gap)}</span>
              </div>
              <div className="flex flex-col gap-1 border-t border-app-border pt-2">
                {theoretical.sectors.map((sector, index) => (
                  <div key={`S${index + 1}`} className="flex items-baseline justify-between gap-2 text-app-label">
                    <span className="text-app-text-dim">S{index + 1}</span>
                    <span className="min-w-0 flex-1 truncate text-app-compact text-app-text-dim">
                      {shortDate(sector.lap.createdAt)} · {m.label_lap()} {sector.lap.lapNumber}
                    </span>
                    <span className="font-mono tabular-nums text-app-text">{formatLapTime(sector.time)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
          {(stats.carBests.length > 1 || !theoretical) && (
            <div className={`flex flex-col gap-1 ${theoretical ? "border-t border-app-border pt-2" : ""}`} data-testid="pace-by-car">
              <div className={LABEL}>{m.trackdetail_by_car()}</div>
              {stats.carBests.map((car) => (
                <div key={car.carId} className="flex items-baseline justify-between gap-2 text-app-label">
                  <span className="min-w-0 truncate text-app-text-secondary">{car.carName}</span>
                  <span className="font-mono tabular-nums text-app-text">{formatLapTime(car.best)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(9rem, 1fr))" }}>
        {tiles.map((tile) => tile.trend && <TrendTile key={tile.key} testId={`pace-tile-${tile.key}`} label={tile.label} tooltip={tile.tooltip} trend={tile.trend} format={tile.format} />)}
      </div>
      <LapSpreadPanels laps={stats.laps} sectorCount={sectorCount} />
    </div>
  );
}
