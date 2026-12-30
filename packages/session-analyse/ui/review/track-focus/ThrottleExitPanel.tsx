import { m } from "@raceiq/client-platform/messages";
import { Lane } from "./Lane";
import { buildCornerInputMetrics } from "./input-analysis";
import { inputLaneSeries } from "./input-lane-series";
import type { CornerInputPanelProps } from "./panel-props";
import { ChartTooltip } from "./ChartTooltip";
import { sampleAt } from "@raceiq/analysis-core/racing/laps/trace/sample";

export function ThrottleExitPanel({
  traces,
  metricTraces = traces,
  primaryLapId,
  corners,
  cornerFracs,
  nominalSpanMeters,
  cursorFrac,
  onCursorFrac,
  visibleRange = null,
  onRangeSelect,
  onZoomOut,
  tooltipMode = "per-lap",
}: CornerInputPanelProps) {
  if (corners.length === 0) return <div className="text-app-text-dim text-sm">{m.trackfocus_no_throttle()}</div>;
  const metrics = buildCornerInputMetrics(metricTraces, primaryLapId, corners, cornerFracs, nominalSpanMeters);
  const tooltip = (channel: "throttle" | "speedKmh") => (frac: number) => (
    <ChartTooltip
      displayMode={tooltipMode}
      rows={traces.map((trace) => ({
        lapNumber: trace.lapNumber,
        color: trace.lapId === primaryLapId ? "var(--app-accent)" : "var(--app-text-dim)",
        isPrimary: trace.lapId === primaryLapId,
        isInvalid: !trace.isValid,
        speedKmh: channel === "speedKmh" ? sampleAt(trace, "speedKmh", frac) : null,
        throttlePct: channel === "throttle" ? sampleAt(trace, "throttle", frac) * 100 : null,
      }))}
    />
  );
  const hoveredMetricIndex = cursorFrac == null ? -1 : metrics.findIndex((metric) => cursorFrac >= metric.corner.distanceStart && cursorFrac <= metric.corner.distanceEnd);
  return (
    <div className="space-y-3">
      <Lane
        title={m.trackfocus_throttle_input()}
        domain={[0, 1]}
        cornerFracs={cornerFracs}
        cursorFrac={cursorFrac}
        onCursorFrac={onCursorFrac}
        visibleRange={visibleRange}
        onRangeSelect={onRangeSelect}
        onZoomOut={onZoomOut}
        tooltip={tooltip("throttle")}
        series={inputLaneSeries(traces, primaryLapId, "throttle")}
      />
      <Lane
        title={m.trackfocus_exit_speed()}
        domain={[0, Math.max(100, ...traces.flatMap((trace) => Array.from(trace.speedKmh)))]}
        cornerFracs={cornerFracs}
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
              {["Segment", "Throttle pickup", "Full throttle", "Pickup → full", "Exit speed", "Pickup variation"].map((h) => (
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
                onClick={() => onCursorFrac(m.throttlePickupFrac ?? m.frac)}
              >
                <td className="p-2">{m.corner.label}</td>
                <td className="p-2">{m.throttlePickupFrac == null ? "—" : `${(m.throttlePickupFrac * 100).toFixed(1)}%`}</td>
                <td className="p-2">{m.fullThrottleFrac == null ? "—" : `${(m.fullThrottleFrac * 100).toFixed(1)}%`}</td>
                <td className="p-2">{m.pickupToFullThrottleS == null ? "—" : `${m.pickupToFullThrottleS.toFixed(2)} s`}</td>
                <td className="p-2">{m.exitSpeedKmh == null ? "—" : `${m.exitSpeedKmh.toFixed(0)} km/h`}</td>
                <td className="p-2">{m.throttlePickupSpreadM == null ? "—" : `±${m.throttlePickupSpreadM.toFixed(1)} m`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
