import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import { type LiveStrategyState, strategyFuelUnit, useLiveStrategyState } from "./live-strategy-state";
import { missingFuelText } from "./PitCallCard";
import { fuelValueText } from "./strategy-format";
import type { TireReading } from "./StrategyTimelineVisuals";

/** Whole laps, rounded down so that a tire never looks to last longer than it does. */
function lapsText(laps: number | null): string {
  return laps == null ? "—" : m.sessions_lap_count({ count: Math.floor(laps) });
}

function firstToCliff(tires: readonly TireReading[]): TireReading | null {
  const lowest = Math.min(...tires.map((tire) => tire.toCliff ?? Infinity));
  const first = tires.filter((tire) => tire.toCliff === lowest);
  return first.length === 1 ? first[0]! : null;
}

function Limit({ term, laps, tone }: { term: string; laps: number | null; tone: string }) {
  return <div className="min-w-0">
    <dt className="truncate text-[0.8em] text-app-text-secondary">{term}</dt>
    <dd className={`truncate text-[1.35em] leading-[1.15] font-semibold tabular-nums ${tone}`}>{lapsText(laps)}</dd>
  </div>;
}

function Tire({ tire, first }: { tire: TireReading; first: boolean }) {
  return <div data-testid={`tire-${tire.label}`} data-first={first || undefined} className="min-w-0">
    <dl className="grid grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)_minmax(0,1fr)] items-end gap-x-[0.5em]">
      <div className="min-w-0">
        <dt className="font-semibold">{tire.label}</dt>
        <dd className="truncate text-[0.9em] tabular-nums text-app-text-secondary"><span className="sr-only">{m.pit_wear_lap()} </span>{tire.wearPerLap == null ? "—" : m.strategy_rate_points({ value: tire.wearPerLap })}</dd>
      </div>
      <Limit term={m.pit_cliff()} laps={tire.toCliff} tone={first ? "text-(--severity-caution)" : ""} />
      <Limit term={m.pit_dead()} laps={tire.toDead} tone="" />
    </dl>
    <div aria-hidden="true" className="mt-[0.25em] h-1.5 overflow-hidden rounded-full bg-app-selected">
      <div className="h-full rounded-full" style={{ width: `${tire.health ?? 0}%`, backgroundColor: tire.healthColor }} />
    </div>
  </div>;
}

function Fuel({ state }: { state: LiveStrategyState }) {
  const { fuel, fuelRate, line, pit } = state;
  const laps = fuel.available ? pit?.fuelLapsRemaining : null;
  const short = line.fuelLimit?.margin != null && line.fuelLimit.margin < 0;
  const amount = fuel.available && fuel.raw != null ? fuelValueText(fuel.raw, strategyFuelUnit(fuel), m) : null;
  return <div data-testid="fuel" data-short={short || undefined} className="flex min-w-0 flex-col items-center justify-center gap-[0.35em] rounded-xl border border-app-border px-[1em] py-[0.5em] text-center @min-[768px]/workspace:col-start-2 @min-[768px]/workspace:row-span-2 @min-[768px]/workspace:row-start-1">
    <p className="max-w-full truncate text-[0.9em]"><span className="text-app-text-secondary">{m.label_fuel()}</span>{amount && <span className="font-semibold tabular-nums"> {amount}</span>}</p>
    <p className={`flex items-baseline gap-[0.4em] leading-none ${short ? "text-(--severity-critical)" : ""}`}>
      <span className="text-[2.2em] leading-none"><DotNumber value={laps == null ? "—" : laps.toFixed(1)} /></span>
      {laps != null && <span className={short ? "" : "text-app-text-secondary"}>{m.pitwindow_laps()}</span>}
    </p>
    <p className="max-w-full truncate text-[0.9em] tabular-nums text-app-text-secondary">{missingFuelText(state) ?? fuelRate}</p>
  </div>;
}

const TIRE_PLACE: Readonly<Record<string, string>> = {
  FL: "@min-[768px]/workspace:col-start-1 @min-[768px]/workspace:row-start-1",
  FR: "@min-[768px]/workspace:col-start-3 @min-[768px]/workspace:row-start-1",
  RL: "@min-[768px]/workspace:col-start-1 @min-[768px]/workspace:row-start-2",
  RR: "@min-[768px]/workspace:col-start-3 @min-[768px]/workspace:row-start-2",
};

/** How many more laps the fuel and each tire last. Games that send no tire wear show the fuel alone. */
export function FuelAndTiresCard({ view, pit }: { view: LiveTelemetryView; pit: LivePitData | null }) {
  const state = useLiveStrategyState({ view, pit });
  if (!state) return null;
  const tires = state.tires.every((tire) => tire.health == null) ? [] : state.tires;
  const first = firstToCliff(tires);
  return (
    <section data-testid="fuel-and-tires" aria-label={`${m.label_fuel()} · ${m.label_tires()}`} className="h-full min-w-0 rounded-app-card bg-app-card px-[22px] py-3 text-app-text">
      <div className="h-full @min-[768px]/workspace:[container-type:size]">
        <div className="grid h-full content-center items-center gap-x-[1.5em] gap-y-[0.7em] leading-tight @min-[768px]/workspace:grid-cols-[minmax(0,1fr)_minmax(8em,auto)_minmax(0,1fr)] @min-[768px]/workspace:text-[clamp(0.625rem,min(14cqh,2.2cqw),1.5rem)]">
          <Fuel state={state} />
          {tires.map((tire) => <div key={tire.label} className={`min-w-0 ${TIRE_PLACE[tire.label]}`}><Tire tire={tire} first={tire === first} /></div>)}
        </div>
      </div>
    </section>
  );
}
