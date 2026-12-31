import { DotNumber } from "@raceiq/client-ui/dot-number";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { formatGear } from "@raceiq/frontend-pure/gear";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { controlInputPercent } from "@raceiq/scene-3d/vehicle-dynamics";

function Pedal({ label, value, color }: { label: string; value: number | undefined; color: string }) {
  const percent = value === undefined ? undefined : controlInputPercent(value);
  return (
    <div className="grid grid-cols-[5.5em_minmax(0,1fr)_3em] items-center gap-3">
      <dt className="truncate text-app-text-secondary">{label}</dt>
      <dd className="contents">
        <span className="h-3 overflow-hidden rounded-full bg-app-selected"><span className="block h-full" style={{ width: `${percent ?? 0}%`, backgroundColor: color }} /></span>
        <span className="text-right font-semibold tabular-nums">{percent === undefined ? "—" : `${percent.toFixed(0)}%`}</span>
      </dd>
    </div>
  );
}

export function InputsCard({ view }: { view: LiveTelemetryView }) {
  const units = useUnits(view.simulator);
  const { speedMps } = view.motion;
  const gear = formatGear(view.inputs.gear) ?? "—";
  return (
    <section data-area="inputs" aria-label={m.iracing_live_inputs()} className="rounded-app-card bg-app-card px-[22px] py-[18px]">
      <div className="live-inputs h-full">
        <dl className="flex h-full items-center gap-[clamp(20px,5cqw,60px)] @max-[767px]/workspace:flex-col @max-[767px]/workspace:items-stretch @max-[767px]/workspace:justify-between @max-[767px]/workspace:gap-2">
          <div className="flex shrink-0 items-end gap-[clamp(12px,2cqw,24px)]">
            <div>
              <dt className="sr-only">{m.dataguide_gear()}</dt>
              <dd className="live-gear flex h-[1em] w-[0.72em] items-center justify-center leading-none font-semibold">{/\d/.test(gear) ? <DotNumber value={gear} /> : gear}</dd>
            </div>
            <div>
              <dt className="sr-only">{m.label_speed()}</dt>
              <dd className="live-speed flex h-[1em] items-end gap-[0.1em] leading-none">
                <span className="flex w-[2.45em] justify-end"><DotNumber value={speedMps === undefined ? "—" : units.speed(speedMps).toFixed(0)} /></span>
                <span className="live-unit leading-none text-app-text-secondary">{units.speedLabel}</span>
              </dd>
            </div>
          </div>
          <div className="grid min-w-0 flex-1 gap-3 @max-[767px]/workspace:flex-none">
            <Pedal label={m.chart_throttle()} value={view.inputs.throttle} color="var(--ch-throttle)" />
            <Pedal label={m.chart_brake()} value={view.inputs.brake} color="var(--ch-brake)" />
          </div>
        </dl>
      </div>
    </section>
  );
}
