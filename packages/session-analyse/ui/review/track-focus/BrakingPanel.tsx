import { m } from "@raceiq/client-platform/messages";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { Lane } from "./Lane";
import { buildCornerInputMetrics } from "./input-analysis";
import { inputLaneSeries } from "./input-lane-series";
import type { CornerInputPanelProps } from "./panel-props";
import { ChartTooltip } from "./ChartTooltip";
import { sampleAt } from "@raceiq/analysis-core/racing/laps/trace/sample";

export function BrakingPanel({
  traces,
  metricTraces = traces,
  primaryLapId,
  corners,
  cornerFracs,
  nominalSpanMeters,
  issues,
  cursorFrac,
  onCursorFrac,
  visibleRange = null,
  onRangeSelect,
  onZoomOut,
  tooltipMode = "per-lap",
}: CornerInputPanelProps & { issues: TuneIssue[] }) {
  if (corners.length === 0) return <div className="text-app-text-dim text-sm">{m.trackfocus_no_braking()}</div>;
  const metrics = buildCornerInputMetrics(metricTraces, primaryLapId, corners, cornerFracs, nominalSpanMeters);
  const markers = issues
    .filter((issue) => issue.kind === "brake-lockup" || issue.kind === "bottoming")
    .flatMap((issue) => (issue.distanceFrac == null ? [] : [{ frac: issue.distanceFrac, color: issue.severity === "critical" ? "var(--status-danger)" : "var(--status-warning)" }]));
  const tooltip = (channel: "brake" | "speedKmh") => (frac: number) => (
    <ChartTooltip
      displayMode={tooltipMode}
      rows={traces.map((trace) => ({
        lapNumber: trace.lapNumber,
        color: trace.lapId === primaryLapId ? "var(--app-accent)" : "var(--app-text-dim)",
        isPrimary: trace.lapId === primaryLapId,
        isInvalid: !trace.isValid,
        speedKmh: channel === "speedKmh" ? sampleAt(trace, "speedKmh", frac) : null,
        brakePct: channel === "brake" ? sampleAt(trace, "brake", frac) * 100 : null,
      }))}
    />
  );
  const hoveredMetricIndex = cursorFrac == null ? -1 : metrics.findIndex((metric) => cursorFrac >= metric.corner.distanceStart && cursorFrac <= metric.corner.distanceEnd);
  return (
    <div className="space-y-3">
      <Lane
        title={m.trackfocus_brake_input()}
        domain={[0, 1]}
        cornerFracs={cornerFracs}
        annotationMarkers={markers}
        cursorFrac={cursorFrac}
        onCursorFrac={onCursorFrac}
        visibleRange={visibleRange}
        onRangeSelect={onRangeSelect}
        onZoomOut={onZoomOut}
        tooltip={tooltip("brake")}
        series={inputLaneSeries(traces, primaryLapId, "brake")}
      />
      <Lane
        title={m.trackfocus_braking_speed()}
        domain={[0, Math.max(100, ...traces.flatMap((trace) => Array.from(trace.speedKmh)))]}
        cornerFracs={cornerFracs}
        annotationMarkers={markers}
        cursorFrac={cursorFrac}
        onCursorFrac={onCursorFrac}
        visibleRange={visibleRange}
        onRangeSelect={onRangeSelect}
        onZoomOut={onZoomOut}
        tooltip={tooltip("speedKmh")}
        series={inputLaneSeries(traces, primaryLapId, "speedKmh")}
      />
      <div className="rounded border border-app-border overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              {["Segment", "Brake onset", "Peak input", "Brake release", "Braking distance", "Trail brake past apex", "Onset variation"].map((h) => (
                <th key={h} className="p-2 text-left">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {metrics.map((m, index) => (
              <tr
                key={m.corner.index}
                className={`border-t border-app-border cursor-pointer transition-colors ${index === hoveredMetricIndex ? "bg-app-accent/15" : "hover:bg-app-surface-hover"}`}
                onClick={() => onCursorFrac(m.brakeOnsetFrac ?? m.frac)}
              >
                <td className="p-2">{m.corner.label}</td>
                <td className="p-2">{m.brakeOnsetFrac == null ? "—" : `${(m.brakeOnsetFrac * 100).toFixed(1)}%`}</td>
                <td className="p-2">{m.peakBrakeInput == null ? "—" : `${(m.peakBrakeInput * 100).toFixed(0)}%`}</td>
                <td className="p-2">{m.brakeReleaseFrac == null ? "—" : `${(m.brakeReleaseFrac * 100).toFixed(1)}%`}</td>
                <td className="p-2">{m.brakingDistanceM == null ? "—" : `${m.brakingDistanceM.toFixed(1)} m`}</td>
                <td className="p-2">{m.trailBrakingDistanceM == null ? "—" : `${m.trailBrakingDistanceM.toFixed(1)} m`}</td>
                <td className="p-2">{m.brakeOnsetSpreadM == null ? "—" : `±${m.brakeOnsetSpreadM.toFixed(1)} m`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-app-caption text-app-text-dim">{m.trackfocus_trail_brake()}</p>
    </div>
  );
}
