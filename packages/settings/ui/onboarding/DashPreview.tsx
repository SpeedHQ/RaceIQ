import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { convertSpeed, speedLabel } from "@raceiq/frontend-pure/speed";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import { Fragment } from "react";

interface Fact { label: string; value: string }

function Facts({ facts }: { facts: readonly Fact[] }) {
  return (
    <dl className="grid grid-cols-2 gap-3.5 @min-[640px]/onboarding:grid-flow-col @min-[640px]/onboarding:auto-cols-fr @min-[640px]/onboarding:grid-cols-none">
      {facts.map(({ label, value }) => (
        <div key={label} className="min-w-0">
          <dt className="text-app-detail text-app-text-secondary first-letter:uppercase">{label}</dt>
          <dd className="text-app-title font-semibold tabular-nums text-app-text [overflow-wrap:anywhere]">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function DashPreview({ speed, speedUnit, wheel, pedals = [], facts }: { speed: string; speedUnit: string; wheel: string; pedals?: readonly { label: string; share: number; color: string }[]; facts: readonly (readonly Fact[])[] }) {
  return (
    <div className="grid gap-7.5 [@media(max-height:860px)]:gap-6">
      <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)] items-center gap-5">
        <div>
          <strong className="block text-7xl leading-[0.95] font-semibold tracking-tighter tabular-nums text-app-text @min-[640px]/onboarding:text-8xl">{speed}</strong>
          <span className="text-xl text-app-text-secondary">{speedUnit}</span>
        </div>
        <img src={wheel} alt="" className="h-30 w-full object-contain @min-[640px]/onboarding:h-47.5" />
      </div>
      {pedals.length > 0 && (
        <div className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4.5 gap-y-3 text-app-subtext text-app-text-secondary">
          {pedals.map(({ label, share, color }) => (
            <Fragment key={label}>
              <span>{label}</span>
              <span className="h-2.5 overflow-hidden rounded-full bg-app-selected"><span className={`block h-full rounded-full ${color}`} style={{ width: `${share * 100}%` }} /></span>
            </Fragment>
          ))}
        </div>
      )}
      {facts.map((row) => <Facts key={row[0]?.label} facts={row} />)}
    </div>
  );
}

/** Live telemetry with sample values in the chosen units. */
export function ExampleDash({ unit, temperatureUnit, wheel }: { unit: "metric" | "imperial"; temperatureUnit: "C" | "F"; wheel: string }) {
  const metric = unit === "metric";
  const speedUnit = metric ? "kmh" : "mph";
  const number = new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 0 });
  const temperature = (celsius: number) => `${number.format(convertTemp(celsius, temperatureUnit, "C"))}°${temperatureUnit}`;
  return (
    <DashPreview
      speed={number.format(convertSpeed(67, speedUnit))}
      speedUnit={speedLabel(speedUnit)}
      wheel={wheel}
      pedals={[{ label: m.dataguide_throttle(), share: 0.86, color: "bg-(--ch-throttle)" }, { label: m.dataguide_brake(), share: 0, color: "bg-(--ch-brake)" }]}
      facts={[
        [
          { label: m.recap_distance(), value: metric ? `${number.format(1240)} m` : `${number.format(1240 * 3.28084)} ft` },
          { label: m.label_weight(), value: metric ? `${number.format(1420)} kg` : `${number.format(1420 * 2.20462)} lb` },
          { label: m.iracing_replay_oil_temp(), value: temperature(104) },
        ],
        [
          { label: m.driver_wheel_fl(), value: temperature(92) },
          { label: m.driver_wheel_fr(), value: temperature(95) },
          { label: m.driver_wheel_rl(), value: temperature(89) },
          { label: m.driver_wheel_rr(), value: temperature(91) },
        ],
      ]}
    />
  );
}
