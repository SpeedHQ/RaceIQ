import { m } from "@raceiq/client-platform/messages";
import { useMemo } from "react";
import { signedBalanceColor } from "@raceiq/scene-3d/colors";
import { ChartSpread } from "./ChartTooltip";
import { nearestCornerLabel } from "./detect-corners";
import { Lane } from "./Lane";
import type { LanePanelProps } from "./panel-props";
import type { TrackCorner } from "@raceiq/client-platform/hooks/track-queries";
import { sampleSeries } from "@raceiq/analysis-core/racing/laps/trace/sample";

interface BalanceLanesProps extends LanePanelProps {
  corners?: TrackCorner[];
}

function verdict(deg: number): string {
  if (Math.abs(deg) < 0.5) return "neutral";
  return deg > 0 ? "understeer" : "oversteer";
}

/**
 * Balance tab: one signed lane showing per-frame axle slip delta (degrees).
 * Positive = understeer (front slips more), negative = oversteer (rear slips
 * more). Every lap dim, best lap in accent, dashed zero line. Empty state
 * when the game reports no slip-angle data at all.
 */
export function BalanceLanes({ traces, primaryLapId, cornerFracs, corners = [], annotationMarkers, cursorFrac, onCursorFrac, visibleRange, onRangeSelect, onZoomOut, tooltipMode = "per-lap" }: BalanceLanesProps) {
  const withBalance = useMemo(() => traces.filter((t) => t.balance != null), [traces]);
  const bestTrace = useMemo(() => withBalance.find((t) => t.lapId === primaryLapId) ?? null, [withBalance, primaryLapId]);

  const domain = useMemo<[number, number]>(() => {
    let maxAbs = 0;
    for (const t of withBalance) {
      const balance = t.balance!;
      for (let i = 0; i < balance.length; i++) maxAbs = Math.max(maxAbs, Math.abs(balance[i]));
    }
    if (maxAbs === 0) return [-2, 2];
    const pad = Math.max(0.3, maxAbs * 0.15);
    return [-maxAbs - pad, maxAbs + pad];
  }, [withBalance]);
  const series = useMemo(
    () => [
      ...withBalance
        .filter((trace) => trace.lapId !== primaryLapId)
        .map((trace) => ({
          x: trace.frac,
          values: trace.balance!,
          color: trace.isValid ? "color-mix(in srgb, var(--app-text-dim) 35%, transparent)" : "color-mix(in srgb, var(--status-danger) 55%, transparent)",
          width: 1,
        })),
      ...(bestTrace ? [{ x: bestTrace.frac, values: bestTrace.balance!, color: "var(--app-accent)", width: 1.8 }] : []),
    ],
    [primaryLapId, bestTrace, withBalance],
  );

  if (withBalance.length === 0) {
    return (
      <div>
        <div className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider mb-1">{m.trackfocus_balance_title()}</div>
        <div className="h-[100px] flex items-center justify-center rounded bg-app-surface border border-app-border text-app-compact text-app-text-dim">{m.trackfocus_no_slip()}</div>
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <div className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider mb-1">{m.trackfocus_balance_scale()}</div>
      <Lane
        bgFill="transparent"
        height={120}
        domain={domain}
        visibleRange={visibleRange}
        onRangeSelect={onRangeSelect}
        onZoomOut={onZoomOut}
        cornerFracs={cornerFracs}
        annotationMarkers={annotationMarkers}
        cursorFrac={cursorFrac}
        onCursorFrac={onCursorFrac}
        series={series}
        tooltip={(f) => {
          const cornerLabel = nearestCornerLabel(corners, cornerFracs, f);
          const samples = withBalance.map((lap) => ({ lap, value: sampleSeries(lap.frac, lap.balance!, f) }));
          if (tooltipMode === "per-lap") {
            return <div className="space-y-0.5 font-mono tabular-nums"><ChartSpread values={samples.map((sample) => sample.value)} format={(value) => `${value >= 0 ? "+" : ""}${value.toFixed(1)}°`} />{samples.sort((a, b) => Math.abs(a.value) - Math.abs(b.value)).map(({ lap, value }) => <div key={lap.lapId}><span className={lap.lapId === primaryLapId ? "text-app-accent" : "text-app-text-muted"}>L{lap.lapNumber}</span>: <span style={{ color: signedBalanceColor(value, 0.5) }}>{value >= 0 ? "+" : ""}{value.toFixed(1)}° {verdict(value)}</span></div>)}</div>;
          }
          const byMagnitude = [...samples].sort((a, b) => Math.abs(a.value) - Math.abs(b.value));
          const middle = Math.floor(byMagnitude.length / 2);
          const median = byMagnitude.length % 2 === 0 ? (byMagnitude[middle - 1].value + byMagnitude[middle].value) / 2 : byMagnitude[middle].value;
          const primary = samples.find(({ lap }) => lap.lapId === primaryLapId)?.value;
          const stats: Array<readonly [string, number | undefined]> = [[m.trackfocus_max(), byMagnitude.at(-1)?.value], [m.trackfocus_median(), median], [m.trackfocus_min(), byMagnitude[0]?.value]];
          stats.splice(primary == null ? 1 : Math.abs(primary) >= Math.abs(median) ? 1 : 2, 0, [m.trackfocus_primary(), primary]);
          return <div className="space-y-0.5 font-mono tabular-nums"><div className="text-app-text-dim">{cornerLabel ?? m.label_balance()}</div><ChartSpread values={samples.map((sample) => sample.value)} format={(value) => `${value >= 0 ? "+" : ""}${value.toFixed(1)}°`} />{stats.map(([label, value]) => <div key={label} className={label === m.trackfocus_primary() ? "text-app-accent" : "text-app-text-muted"}>{label}: <span style={{ color: value == null ? "var(--app-text)" : signedBalanceColor(value, 0.5) }}>{value == null ? "—" : `${value >= 0 ? "+" : ""}${value.toFixed(1)}° ${verdict(value)}`}</span></div>)}</div>;
        }}
      />
    </div>
  );
}
