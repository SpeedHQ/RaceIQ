import type { ReactNode } from "react";
import { m } from "@raceiq/client-platform/messages";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { controlInputPercent } from "@raceiq/scene-3d/vehicle-dynamics";
import { getGame } from "@raceiq/shared/games/registry";
import { getFuelAmount } from "@raceiq/shared/games/telemetry";
import { LiveCard } from "../live/LiveCard";

function Metric({ label, value, unit }: { label: string; value: string | undefined; unit?: string }) {
  return (
    <div className="min-w-0">
      <dt className="truncate text-app-subtext text-app-text-secondary">{label}</dt>
      <dd className="text-app-title font-semibold whitespace-nowrap tabular-nums">
        {value ?? "—"}{value !== undefined && unit && <span className="ml-1 text-app-label font-normal text-app-text-secondary">{unit}</span>}
      </dd>
    </div>
  );
}

function Metrics({ children }: { children: ReactNode }) {
  return <dl className="grid grid-cols-2 gap-x-4 gap-y-3 @min-[768px]/workspace:grid-cols-4">{children}</dl>;
}

export function IRacingLiveCards({ view }: { view: LiveTelemetryView }) {
  const units = useUnits("iracing");
  const { acceleration, attitude } = view.motion;
  const { airTemperatureC, trackTemperatureC } = view.weather;
  const { suspensionTravelM } = view.tires;
  const { clutch, steer } = view.inputs;
  const fuel = view.fuel.amount === undefined ? undefined : getFuelAmount(view.fuel.amount, getGame("iracing").telemetry.fuel);
  const lapPercent = view.timing.lapFraction === undefined ? undefined : Math.max(0, Math.min(100, view.timing.lapFraction * 100));
  return <>
    <LiveCard title={m.iracing_live_title()} action={<span className="text-app-subtext text-status-success">{m.iracing_live_receiving()}</span>}>
      <p className="mb-3 text-app-subtext text-app-text-secondary">{m.iracing_live_subtitle()}</p>
      <Metrics>
        <Metric label={m.dataguide_rpm()} value={view.engine.rpm?.toFixed(0)} unit="rpm" />
        <Metric label={m.streaming_clutch()} value={clutch === undefined ? undefined : `${controlInputPercent(clutch).toFixed(0)}%`} />
        <Metric label={m.analyse_chart_steering()} value={steer === undefined ? undefined : `${(steer / 127 * 100).toFixed(0)}%`} />
        <Metric label={m.iracing_live_lap_progress()} value={lapPercent === undefined ? undefined : `${lapPercent.toFixed(0)}%`} />
        {fuel && <Metric label={m.iracing_live_fuel_remaining()} value={fuel.amount.toFixed(1)} unit={fuel.unit} />}
        {airTemperatureC !== undefined && <Metric label={m.analyse_air()} value={units.temp(airTemperatureC).toFixed(1)} unit={units.tempLabel} />}
        {trackTemperatureC !== undefined && <Metric label={m.analyse_track()} value={units.temp(trackTemperatureC).toFixed(1)} unit={units.tempLabel} />}
      </Metrics>
      <p className="mt-4 text-app-label text-app-text-muted">{m.iracing_live_snapshot_note()}</p>
      <p className="mt-1 text-app-label text-app-text-muted">{m.iracing_live_position_note()}</p>
    </LiveCard>
    {(acceleration || attitude) && <LiveCard title={m.iracing_live_motion()}>
      <Metrics>
        {acceleration && <><Metric label={m.iracing_live_lateral_g()} value={(acceleration.x / 9.80665).toFixed(2)} unit="g" /><Metric label={m.iracing_live_longitudinal_g()} value={(acceleration.z / 9.80665).toFixed(2)} unit="g" /></>}
        {attitude && <><Metric label={m.iracing_live_roll()} value={(attitude.roll * 180 / Math.PI).toFixed(1)} unit="°" /><Metric label={m.iracing_live_pitch()} value={(attitude.pitch * 180 / Math.PI).toFixed(1)} unit="°" /></>}
      </Metrics>
    </LiveCard>}
    {suspensionTravelM && <LiveCard title={m.iracing_live_suspension()}>
      <Metrics>{(["fl", "fr", "rl", "rr"] as const).map((wheel) => <Metric key={wheel} label={wheel.toUpperCase()} value={(suspensionTravelM[wheel] * 1000).toFixed(1)} unit="mm" />)}</Metrics>
    </LiveCard>}
  </>;
}
