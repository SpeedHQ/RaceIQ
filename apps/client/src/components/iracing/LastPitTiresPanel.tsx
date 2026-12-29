import { m } from "@raceiq/client-platform/messages";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { formatClock } from "@raceiq/overlays/timing-common";
import type { LastPitReading, LastPitTires } from "@raceiq/shared/telemetry/live/last-pit-tires";
import { Metric } from "./Metric";

function ReadingGroup({ label, reading, format, unit }: { label: string; reading: LastPitReading; format: (value: number) => string; unit: string }) {
  return <div role="group" aria-label={label}>
    <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 text-sm">
      <h3 className="text-app-text-secondary">{label}</h3>
      <span className="text-xs text-app-text-muted">{m.iracing_live_last_pit_reading({ age: formatClock(reading.unchangedForMs / 1000) })}</span>
    </div>
    <div className="grid grid-cols-[repeat(auto-fit,minmax(9rem,1fr))] gap-3">
      {(["fl", "fr", "rl", "rr"] as const).map((corner) => {
        const value = reading.wheels[corner];
        return <Metric key={corner} label={corner.toUpperCase()} value={value === null ? "—" : format(value)} unit={value === null ? undefined : unit} />;
      })}
    </div>
  </div>;
}

export function LastPitTiresPanel({ tires }: { tires: LastPitTires }) {
  const units = useUnits("iracing");
  return <section aria-label={m.iracing_live_last_pit_tires()} className="space-y-4 rounded-xl border border-app-border bg-app-surface p-4">
    <h2 className="text-xs font-semibold uppercase tracking-wide text-app-text-muted">{m.iracing_live_last_pit_tires()}</h2>
    {!tires.carcassMiddleC && !tires.wear && <p className="text-sm text-app-text-secondary">{m.iracing_live_last_pit_empty()}</p>}
    {tires.carcassMiddleC && <ReadingGroup label={m.iracing_live_last_pit_carcass()} reading={tires.carcassMiddleC} format={(celsius) => units.temp(celsius).toFixed(0)} unit={units.tempLabel} />}
    {tires.wear && <ReadingGroup label={m.iracing_live_last_pit_wear()} reading={tires.wear} format={(fraction) => (fraction * 100).toFixed(0)} unit="%" />}
  </section>;
}
