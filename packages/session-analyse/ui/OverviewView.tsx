import { type SemanticTuneSample, wheelValue } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import { stintStats } from "@raceiq/analysis-core/racing/laps/stint-stats";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import type { CornerKey, SessionAnalyseHost } from "../contracts/ui";
import { useSessionAnalyseHost } from "./host";
import { ReviewTrackStats } from "./OverviewSkeleton";
import type { FocusLapDetail } from "./useFocusLapDetail";
import type { LapReview } from "./useLapReview";

type Units = ReturnType<SessionAnalyseHost["useUnits"]>;

interface OverviewViewProps {
  review: LapReview;
  detail: FocusLapDetail;
  sessionLabel?: string;
  /** Rendered between the lap stats and the sector breakdown. */
  children?: ReactNode;
}

export function OverviewView({ review, detail, sessionLabel, children }: OverviewViewProps) {
  const { m, Button, SectorMap, sectorIndexForTelemetryIndex, metricDisplayValue, useTirePressureOptimal, useUnits } = useSessionAnalyseHost();
  const { gameId, displayedLaps, focusLap, aligned } = review;
  const { telemetry, sectorTimes, sectorCount, corners, metrics, metric, metricKey, setMetricKey, ranges, issues } = detail;
  const units = useUnits(gameId);
  const pressureOptimal = useTirePressureOptimal(gameId, focusLap?.carId);
  const reviewStats = useMemo(() => stintStats(displayedLaps), [displayedLaps]);
  // Only the hovered sector's bars show the cursor line.
  const [hoverPos, setHoverPos] = useState<{ sector: number; idx: number } | null>(null);
  const issueMarkers = useIssueMarkers(issues);

  const cursor = useCornerCursor(hoverPos?.idx, detail);
  const readout = useMetricReadout(metric, units);

  return (
    <>
      <ReviewTrackStats stats={reviewStats} issueCount={issues?.length ?? 0} />
      {children}
      <div className="border-b border-app-border">
        <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-app-border">
          <span className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{sessionLabel}</span>
          <div className="flex gap-1 flex-wrap justify-end">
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
        <div className="border-b border-app-border px-3 py-2 text-app-micro text-app-text-dim">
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
        <div className="grid grid-cols-1 @3xl/workspace:grid-cols-2">
          <div className="min-w-0 border-b border-app-border @3xl/workspace:border-b-0 @3xl/workspace:border-r">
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
          <SectorBreakdown detail={detail} units={units} hoveredSector={hoverPos?.sector} cursor={cursor} />
        </div>
        {ranges && (
          <div className="px-4 py-1.5 text-app-compact text-app-text-dim border-t border-app-border">
            {metric.label}: bars span min→max, tick = average · shared scale {Math.round(metricDisplayValue(metric, ranges.domain[0], units.temperatureUnit))}–
            {Math.round(metricDisplayValue(metric, ranges.domain[1], units.temperatureUnit))} {metric.quantity === "temperature" ? units.tempLabel : metric.unit}
          </div>
        )}
      </div>
      {gameId !== "iracing" && <EndOfLapTires review={review} corners={corners} telemetry={telemetry} pressureOptimal={pressureOptimal} />}
    </>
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
  const { CORNERS, tuneMetricValue } = useSessionAnalyseHost();
  return useMemo(() => {
    if (hoverIndex === undefined) return undefined;
    const f = telemetry[hoverIndex];
    if (!f) return undefined;
    return Object.fromEntries(CORNERS.map((corner, index) => [corner, tuneMetricValue(f, metric, index)]).filter(([, value]) => value !== undefined)) as Partial<Record<CornerKey, number>>;
  }, [hoverIndex, telemetry, metric.key]);
}

/** Hover readout for the map: the selected metric's four corner values at the cursor's point on the lap. */
function useMetricReadout(metric: FocusLapDetail["metric"], units: Units) {
  const { CORNERS, bandColor, tuneMetricValue } = useSessionAnalyseHost();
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
  const { m, CornerBars, formatLapTime } = useSessionAnalyseHost();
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

function EndOfLapTires({ review, corners, telemetry, pressureOptimal }: {
  review: LapReview;
  corners: FocusLapDetail["corners"];
  telemetry: FocusLapDetail["telemetry"];
  pressureOptimal: ReturnType<SessionAnalyseHost["useTirePressureOptimal"]>;
}) {
  const { m, TireGrid } = useSessionAnalyseHost();
  const { gameId, aligned } = review;
  const game = tryGetGame(gameId);
  const healthAvailable = telemetry.some((sample) => wheelValue(sample, "tireWearFraction", 0) != null);
  return (
    <div>
      {corners ? (
        <TireGrid
          title={m.analyse_tires_end_of_lap()}
          corners={corners}
          healthThresholds={game?.tireHealthThresholds ?? { green: 0.85, yellow: 0.7 }}
          tempThresholds={{ blue: 70, orange: 100, red: 110 }}
          pressureOptimal={pressureOptimal}
          brakeTempThresholds={game?.brakeTempThresholds}
          healthAvailable={healthAvailable}
        />
      ) : (
        <div className="p-3 text-xs text-app-text-dim">{aligned.isLoading ? m.review_loading_tyre_state() : m.review_no_stored_telemetry()}</div>
      )}
    </div>
  );
}
