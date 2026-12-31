import { type ReactNode, useMemo } from "react";
import type { SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import { buildLiveRanges, CornerBars, tuneMetricsFor } from "@raceiq/session-analyse/ui";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";

/**
 * CurrentLapTireStrip — compact rows of per-corner range bars,
 * with tighter spacing, for live dashboard's bottom strip. Live dashboard
 * replacement for sector-by-sector breakdown, which reviews completed lap
 * rather than what car is doing right now.
 */
export function CurrentLapTireStrip({ telemetry }: { telemetry: SemanticTuneSample[] }) {
  const units = useUnits();
  const models = useMemo(
    () =>
      tuneMetricsFor(telemetry).flatMap((metric) => {
        const model = buildLiveRanges(telemetry, metric);
        return model && Object.values(model.ranges).some((range) => range.n > 0) ? [{ metric, model }] : [];
      }),
    [telemetry],
  );

  // Fuel: min→median→max over trace, on padded domain — same math/visual as a
  // single tyre corner bar so it aligns in row.
  const fuel = useMemo(() => {
    const fuelUnit = telemetry.find((sample) => sample.fuel !== undefined)?.fuelUnit;
    const values = telemetry
      .map((sample) => (sample.fuel === undefined ? undefined : sample.fuelUnit === "fraction" ? sample.fuel * 100 : sample.fuel))
      .filter((value): value is number => value !== undefined && Number.isFinite(value));
    if (values.length === 0) return null;
    const min = Math.min(...values);
    const max = Math.max(...values);
    values.sort((a, b) => a - b);
    const middle = values.length >> 1;
    const median = values.length % 2 === 0 ? (values[middle - 1] + values[middle]) / 2 : values[middle];
    const pad = Math.max(fuelUnit === "litre" ? 1 : 5, (max - min) * 0.15);
    return {
      min,
      median,
      max,
      domain: [Math.floor(min - pad), Math.ceil(max + pad)] as [number, number],
      unit: fuelUnit === "litre" ? "L" : "%",
    };
  }, [telemetry]);

  const temperatures = models.filter(({ metric }) => metric.quantity === "temperature");
  const others = models.filter(({ metric }) => metric.quantity !== "temperature");
  const bars = ({ metric, model }: (typeof models)[number]) => (
    <BarGroup key={metric.key} label={metric.label} unit={metric.quantity === "temperature" ? units.tempLabel : metric.unit}>
      <CornerBars ranges={model.ranges} domain={model.domain} metric={metric} height={64} tempLabel={units.tempLabel} temperatureUnit={units.temperatureUnit} />
    </BarGroup>
  );

  return (
    <div className="grid gap-2">
      {temperatures.length > 0 && <div className="grid grid-cols-2 gap-x-6 gap-y-2">{temperatures.map(bars)}</div>}
      <div className="grid grid-cols-3 gap-x-3 gap-y-2">
        {others.map(bars)}
        {fuel && (
          <BarGroup label={m.label_fuel()} unit={fuel.unit}>
            <FuelCell min={fuel.min} median={fuel.median} max={fuel.max} domain={fuel.domain} unit={fuel.unit} />
          </BarGroup>
        )}
      </div>
    </div>
  );
}

function BarGroup({ label, unit, children }: { label: string; unit: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-baseline justify-between gap-1">
        <span title={label} className="truncate text-app-caption font-semibold uppercase tracking-wider text-app-text-muted">{label}</span>
        <span className="shrink-0 text-app-micro text-app-text-dim">{unit}</span>
      </div>
      {children}
    </div>
  );
}

/** Single fuel bar mirroring one CornerBars cell (min→median→max), so it
 * lines up with tyre bars in same row. */
function FuelCell({ min, median, max, domain, unit }: { min: number; median: number; max: number; domain: [number, number]; unit: string }) {
  const [lo, hi] = domain;
  const span = hi - lo || 1;
  const pct = (v: number) => Math.min(100, Math.max(0, ((v - lo) / span) * 100));
  const color = "var(--app-accent)";
  return (
    <div className="flex items-end justify-between gap-1">
      <div className="flex flex-col items-center gap-1 flex-1 min-w-0">
        <div className="relative w-full max-w-[15px] rounded bg-app-progress-track border border-app-border" style={{ height: 64 }}>
          <div className="absolute left-0 right-0 rounded opacity-30" style={{ background: color, bottom: `${pct(min)}%`, top: `${100 - pct(max)}%` }} />
          <div className="absolute left-[-2px] right-[-2px] h-[2px]" style={{ background: color, bottom: `${pct(median)}%` }} />
        </div>
        <span className="text-app-caption font-mono tabular-nums" style={{ color }}>
          {Math.round(median)}
        </span>
        <span className="text-app-micro text-app-text-dim uppercase">{unit}</span>
      </div>
    </div>
  );
}
