import { type SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import { stintStats } from "@raceiq/analysis-core/racing/laps/stint-stats";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import type { CornerKey } from "./review/SectorRangeBreakdown";
import { ReviewTrackStats } from "./OverviewSkeleton";
import type { FocusLapDetail } from "./useFocusLapDetail";
import type { LapReview } from "./useLapReview";
import { SectorMap } from "./review/SectorMap";
import { CORNERS, CornerBars, bandColor, metricDisplayValue, sectorIndexForTelemetryIndex, tuneMetricValue } from "./review/SectorRangeBreakdown";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

type Units = ReturnType<typeof useUnits>;

interface OverviewViewProps {
  review: LapReview;
  detail: FocusLapDetail;
  sessionLabel?: string;
  /** Rendered between the lap stats and the sector breakdown. */
  children?: ReactNode;
}

export function OverviewView({ review, detail, sessionLabel, children }: OverviewViewProps) {
  const { gameId, displayedLaps, focusLap, aligned } = review;
  const { telemetry, sectorTimes, sectorCount, metrics, metric, metricKey, setMetricKey, ranges, issues } = detail;
  const units = useUnits(gameId);
  const reviewStats = useMemo(() => stintStats(displayedLaps), [displayedLaps]);
  // Only the hovered sector's bars show the cursor line.
  const [hoverPos, setHoverPos] = useState<{ sector: number; idx: number } | null>(null);
  const issueMarkers = useIssueMarkers(issues);

  const cursor = useCornerCursor(hoverPos?.idx, detail);
  const readout = useMetricReadout(metric, units);

  return (
    <div className="space-y-3">
      <ReviewTrackStats stats={reviewStats} issueCount={issues?.length ?? 0} />
      {children}
      <section className="min-w-0 overflow-hidden rounded-lg border border-app-border bg-app-surface-alt/30">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-app-border px-4 py-2.5">
          <span className="text-app-compact font-semibold uppercase tracking-wider text-app-text-muted">{sessionLabel}</span>
          <div className="flex flex-wrap justify-end gap-1">
            {metrics.map((option) => (
              <Button
                key={option.key}
                variant="app-ghost"
                size="app-sm"
                onClick={() => setMetricKey(option.key)}
                className={`!border text-app-compact ${option.key === metricKey ? "border-app-accent text-app-accent bg-app-accent/10" : "border-app-border text-app-text-muted hover:text-app-text"}`}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>
        <div className="border-b border-app-border px-4 py-2 text-app-micro text-app-text-dim">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold uppercase tracking-wider text-app-text-muted">{m.review_legend()}</span>
            <span className="inline-flex items-center gap-1">
              <span className="h-2 w-3 rounded-sm border border-app-border bg-app-text-muted/40" aria-hidden="true" />
              {m.review_range()}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-px w-3 bg-app-text-muted" aria-hidden="true" />
              {m.review_median()}
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="h-0.5 w-3 rounded bg-app-accent" aria-hidden="true" />
              {m.review_current_map_value()}
            </span>
          </div>
        </div>
        <div className="grid grid-cols-1 @4xl/workspace:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
          <div className="min-w-0 border-b border-app-border p-2 @4xl/workspace:border-b-0 @4xl/workspace:border-r">
            {telemetry.length > 0 ? (
              <SectorMap
                gameId={gameId}
                telemetry={telemetry}
                sectorTimes={sectorTimes}
                showTimes={false}
                trackId={focusLap?.trackId}
                issueMarkers={issueMarkers}
                readout={readout}
                onHover={(idx) =>
                  setHoverPos(
                    idx == null
                      ? null
                      : {
                          sector: sectorTimes ? sectorIndexForTelemetryIndex(idx, sectorTimes.boundaryIndices, sectorCount) : 0,
                          idx,
                        },
                  )
                }
              />
            ) : (
              <div className="p-4 text-xs text-app-text-dim">{aligned.isLoading ? m.review_loading() : m.review_no_telemetry()}</div>
            )}
          </div>
          <div className="min-w-0 p-2">
            <SectorBreakdown detail={detail} units={units} hoveredSector={hoverPos?.sector} cursor={cursor} />
          </div>
        </div>
        {ranges && (
          <div className="border-t border-app-border px-4 py-1.5 text-app-compact text-app-text-dim">
            {metric.label}: bars span min→max, tick = average · shared scale {Math.round(metricDisplayValue(metric, ranges.domain[0], units.temperatureUnit))}–
            {Math.round(metricDisplayValue(metric, ranges.domain[1], units.temperatureUnit))} {metric.quantity === "temperature" ? units.tempLabel : metric.unit}
          </div>
        )}
      </section>
    </div>
  );
}

function useIssueMarkers(issues: FocusLapDetail["issues"]) {
  return useMemo(() => {
    const seen = new Set<number>();
    return (issues ?? []).flatMap((issue) => {
      const fraction = issue.distanceFrac;
      if (fraction == null || !Number.isFinite(fraction) || seen.has(fraction)) return [];
      seen.add(fraction);
      const color = issue.severity === "critical" ? "var(--status-danger)" : issue.severity === "warn" ? "var(--status-warning)" : "var(--status-info)";
      return [{ fraction, color }];
    });
  }, [issues]);
}

function useCornerCursor(hoverIndex: number | undefined, { telemetry, metric }: FocusLapDetail) {
  return useMemo(() => {
    if (hoverIndex === undefined) return undefined;
    const f = telemetry[hoverIndex];
    if (!f) return undefined;
    return Object.fromEntries(CORNERS.map((corner, index) => [corner, tuneMetricValue(f, metric, index)]).filter(([, value]) => value !== undefined)) as Partial<Record<CornerKey, number>>;
  }, [hoverIndex, telemetry, metric.key]);
}

/** Hover readout for the map: the selected metric's four corner values at the cursor's point on the lap. */
function useMetricReadout(metric: FocusLapDetail["metric"], units: Units) {
  return useCallback(
    (frame: SemanticTuneSample) => {
      return CORNERS.map((corner, index) => {
        const value = tuneMetricValue(frame, metric, index);
        return {
          label: corner,
          value:
            value === undefined
              ? "—"
              : `${metric.quantity === "temperature" ? units.temp(value).toFixed(1) : value.toFixed(metric.key === "wear" ? 0 : 1)} ${metric.quantity === "temperature" ? units.tempLabel : metric.unit}`,
          color: value === undefined ? undefined : metric.semantic ? bandColor(value) : metric.accent,
        };
      });
    },
    [metric, units],
  );
}

function SectorBreakdown({ detail, units, hoveredSector, cursor }: {
  detail: FocusLapDetail;
  units: Units;
  hoveredSector: number | undefined;
  cursor: Partial<Record<CornerKey, number>> | undefined;
}) {
  const { sectorTimes, sectorCount, ranges, metric } = detail;
  return (
    <div className="min-w-0 divide-y divide-app-border">
      {Array.from({ length: sectorCount }, (_, i) => `S${i + 1}`).map((label, i) => (
        <div key={label} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-3 p-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="h-1 w-6 rounded" style={{ background: SECTOR_COLOR_VARS[i % SECTOR_COLOR_VARS.length] }} />
              <span className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{label}</span>
            </div>
            <div className="mt-1 text-sm font-mono tabular-nums text-app-text">{sectorTimes && sectorTimes.times[i] > 0 ? formatLapTime(sectorTimes.times[i]) : "—"}</div>
          </div>
          {ranges ? (
            <CornerBars
              ranges={ranges.sectors[i]}
              domain={ranges.domain}
              metric={metric}
              cursor={hoveredSector === i ? cursor : undefined}
              tempLabel={units.tempLabel}
              temperatureUnit={units.temperatureUnit}
            />
          ) : (
            <div className="text-xs text-app-text-dim">{m.review_no_telemetry()}</div>
          )}
        </div>
      ))}
    </div>
  );
}

