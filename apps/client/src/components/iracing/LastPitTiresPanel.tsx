import { m } from "@raceiq/client-platform/messages";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { formatClock } from "@raceiq/overlays/timing-common";
import type { LastPitReading, LastPitTires } from "@raceiq/shared/telemetry/live/last-pit-tires";
import { LiveCard } from "../live/LiveCard";
import { Metric, Metrics } from "./Metric";

function ReadingGroup({ label, reading, format, unit }: { label: string; reading: LastPitReading; format: (value: number) => string; unit: string }) {
  return (
    <div role="group" aria-label={label}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-app-body font-semibold text-app-text">{label}</h3>
        <span className="text-app-label text-app-text-muted">{m.iracing_live_last_pit_reading({ age: formatClock(reading.unchangedForMs / 1000) })}</span>
      </div>
      <Metrics>
        {(["fl", "fr", "rl", "rr"] as const).map((corner) => {
          const value = reading.wheels[corner];
          return <Metric key={corner} label={corner.toUpperCase()} value={value === null ? undefined : format(value)} unit={unit} />;
        })}
      </Metrics>
    </div>
  );
}

export function LastPitTiresPanel({ tires }: { tires: LastPitTires }) {
  const units = useUnits("iracing");
  return (
    <LiveCard title={m.iracing_live_last_pit_tires()}>
      <div className="space-y-5">
        {!tires.carcassMiddleC && !tires.wear && <p className="text-app-subtext text-app-text-secondary">{m.iracing_live_last_pit_empty()}</p>}
        {tires.carcassMiddleC && <ReadingGroup label={m.iracing_live_last_pit_carcass()} reading={tires.carcassMiddleC} format={(celsius) => units.temp(celsius).toFixed(0)} unit={units.tempLabel} />}
        {tires.wear && <ReadingGroup label={m.iracing_live_last_pit_wear()} reading={tires.wear} format={(fraction) => (fraction * 100).toFixed(0)} unit="%" />}
      </div>
    </LiveCard>
  );
}
