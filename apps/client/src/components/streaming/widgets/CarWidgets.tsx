import { cn } from "@raceiq/frontend-pure/class-names";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import { severityColor, severityRangeColor } from "@raceiq/scene-3d/colors";
import type { TireTemperatureReading } from "@raceiq/scene-3d/tire-temperature-profile";
import type { OverlayConfig } from "@/lib/streaming-config";
import type { OverlayCorner, OverlayData, OverlayPressure } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { isUndamaged } from "@/lib/car-damage";
import { CarDamageDiagram } from "../../telemetry/CarDamageDiagram";
import { WheelCard } from "../../telemetry/WheelCard";
import { DASH, formatOverlayFixed, OverlayMeter, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";

const AXLES: readonly (readonly [OverlayCorner, OverlayCorner])[] = [["fl", "fr"], ["rl", "rr"]];
const IDLE_WHEEL = { state: "idle" as const, slipRatio: 0 };
const FALLBACK_THRESHOLDS_C = { cold: 75, warm: 115, hot: 150 };
const LITRES_PER_US_GALLON = 3.785411784;
const NO_CARCASS_BANDS = [null, null, null] as const;

function formatPressure(pressure: OverlayPressure | undefined): string {
  return pressure === undefined ? DASH : `${pressure.value.toFixed(pressure.unit === "psi" ? 1 : 0)} ${pressure.unit}`;
}

type OverlayTireWheel = NonNullable<OverlayData["tires"]>["wheels"][OverlayCorner];

/** Only bands the game reports; the single carcass reading is dropped when a left/middle/right split exists. */
function temperatureReadings(wheel: OverlayTireWheel): TireTemperatureReading[] {
  const readings: TireTemperatureReading[] = [];
  if (wheel.tempC !== undefined) readings.push({ kind: "surface", value: wheel.tempC });
  if (wheel.coreTempC !== undefined) readings.push({ kind: "core", value: wheel.coreTempC });
  if (wheel.carcassBandsC === undefined && wheel.carcassTempC !== undefined) readings.push({ kind: "carcass", value: wheel.carcassTempC });
  return readings.length > 0 || wheel.carcassBandsC !== undefined ? readings : [{ kind: "surface", value: null }];
}

export function TiresWidget({ data, unit }: { data: OverlayData; unit: OverlayConfig["unit"] }) {
  const tires = data.tires;
  const tempUnit = unit === "imperial" ? "F" : "C";
  const tempFn = (celsius: number) => convertTemp(celsius, tempUnit, "C");
  const healthAvailable = !!tires && Object.values(tires.wheels).some((wheel) => wheel.healthPct !== undefined);
  const wheel = (corner: OverlayCorner, outerSide: "left" | "right") => {
    const state = tires!.wheels[corner];
    return (
      <WheelCard
        label={corner.toUpperCase()}
        readable
        temperatureReadings={temperatureReadings(state)}
        carcassBands={state.carcassBandsC ?? NO_CARCASS_BANDS}
        wear={state.healthPct === undefined ? 0 : 1 - state.healthPct / 100}
        tireStatus={null}
        outerSide={outerSide}
        wheelState={IDLE_WHEEL}
        steerAngle={0}
        thresholds={tires!.thresholdsC ?? FALLBACK_THRESHOLDS_C}
        tempFn={tempFn}
        tempUnit={tempUnit}
        onRumble={false}
        puddleDepth={0}
        brakeTemp={state.brakeTempC}
        showWheelState={false}
        tempCaption={m.analyse_wheels_temp()}
        healthCaption={m.streaming_health()}
        healthAvailable={healthAvailable}
      />
    );
  };
  const pressure = (corner: OverlayCorner) => (
    <span className="self-center font-mono text-app-label tabular-nums text-app-text-muted">{formatPressure(tires!.wheels[corner].pressure)}</span>
  );
  return (
    <OverlayPanel title={m.streaming_tires_title()} meta={tires?.compound}>
      {data.tiresDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : !tires ? <OverlayNotice>{m.streaming_tires_waiting()}</OverlayNotice> : (
        <div className="grid h-full grid-rows-2 px-2">
          {AXLES.map(([left, right]) => (
            <div key={left} className="flex items-start justify-between gap-2">
              {wheel(left, "left")}
              {pressure(left)}
              {pressure(right)}
              {wheel(right, "right")}
            </div>
          ))}
        </div>
      )}
    </OverlayPanel>
  );
}

export const PIT_LIMIT_LABEL = { fuel: m.streaming_pit_limited_fuel, tires: m.streaming_pit_limited_tires } as const;

export function fuelLapsColor(laps: number | undefined): string | undefined {
  if (laps === undefined || laps >= 5) return undefined;
  return severityColor(laps < 1.5 ? 3 : laps < 3 ? 2 : 1);
}

type OverlayFuelData = NonNullable<OverlayData["fuel"]>;
type DisplayFuel = Omit<OverlayFuelData, "unit"> & { unit: OverlayFuelData["unit"] | "gal"; capacity?: number; capacityUnit: "L" | "gal" };

/** Litres convert to US gallons for imperial; percentage readings keep their native unit. */
export function fuelAmountForDisplay(amount: number, nativeUnit: OverlayFuelData["unit"], unit: OverlayConfig["unit"]): { amount: number; unit: DisplayFuel["unit"] } {
  return nativeUnit === "L" && unit === "imperial" ? { amount: amount / LITRES_PER_US_GALLON, unit: "gal" } : { amount, unit: nativeUnit };
}

function fuelForDisplay(fuel: OverlayFuelData, unit: OverlayConfig["unit"]): DisplayFuel {
  const imperial = unit === "imperial";
  const toDisplay = (litres: number | undefined) => litres === undefined || !imperial ? litres : litres / LITRES_PER_US_GALLON;
  const capacity = { capacity: toDisplay(fuel.capacityL), capacityUnit: imperial ? "gal" as const : "L" as const };
  if (fuel.unit !== "L" || !imperial) return { ...fuel, ...capacity };
  return { ...fuel, ...capacity, amount: fuel.amount / LITRES_PER_US_GALLON, perLap: toDisplay(fuel.perLap), unit: "gal" };
}

function FuelReadout({ fuel }: { fuel: DisplayFuel }) {
  const fillPct = fuel.fillRatio === undefined ? undefined : fuel.fillRatio * 100;
  const levelColor = fillPct === undefined ? "var(--app-accent)" : severityRangeColor(100 - fillPct, [70, 85, 92]);
  return (
    <div className="flex h-full flex-col justify-between gap-3 p-3">
      <div className="flex items-end justify-between gap-4">
        <div className="flex items-baseline gap-1.5">
          <span className="font-mono text-5xl font-bold leading-none tabular-nums">{fuel.amount.toFixed(1)}</span>
          <span className="text-app-subtext font-medium text-app-text-muted">{fuel.unit}</span>
        </div>
        <div className="flex flex-col items-end gap-0.5 font-mono text-app-detail tabular-nums text-app-text-secondary">
          {fuel.capacity !== undefined && <span>{m.overlays_car_fuel_capacity()} {fuel.capacity.toFixed(1)} {fuel.capacityUnit}</span>}
          {fillPct !== undefined && fuel.unit !== "%" && <span>{Math.round(fillPct)}%</span>}
        </div>
      </div>
      <OverlayMeter label={m.streaming_fuel_title()} value={fillPct} color={levelColor} className="h-2.5" />
      <div className="grid grid-cols-3 gap-3 border-t border-app-border pt-3">
        <OverlayStat label={m.streaming_fuel_per_lap()} value={formatOverlayFixed(fuel.perLap, 2)} unit={fuel.perLap === undefined ? undefined : fuel.unit} valueClassName="text-app-heading" />
        <OverlayStat label={m.streaming_fuel_laps_left()} value={formatOverlayFixed(fuel.lapsRemaining, 1)} color={fuelLapsColor(fuel.lapsRemaining)} valueClassName="text-app-heading" />
        <OverlayStat label={m.streaming_pit_in()} value={formatOverlayFixed(fuel.pitInLaps, 1)} unit={fuel.pitInLaps === undefined ? undefined : m.streaming_laps_unit()} valueClassName="text-app-heading" />
      </div>
    </div>
  );
}

export function FuelWidget({ data, unit }: { data: OverlayData; unit: OverlayConfig["unit"] }) {
  const fuel = data.fuel;
  return (
    <OverlayPanel title={m.streaming_fuel_title()} meta={fuel?.limitedBy && PIT_LIMIT_LABEL[fuel.limitedBy]()}>
      {data.fuelDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : fuel ? <FuelReadout fuel={fuelForDisplay(fuel, unit)} /> : <OverlayNotice>{m.streaming_fuel_waiting()}</OverlayNotice>}
    </OverlayPanel>
  );
}

export function DamageWidget({ data }: { data: OverlayData }) {
  const { damage, damageDataStatus } = data;
  return (
    <OverlayPanel title={m.streaming_damage_title()} meta={damage && isUndamaged(damage) ? m.f1live_damage_all_clear() : undefined}>
      {damageDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : damageDataStatus === "waiting" || !damage ? <OverlayNotice>{m.streaming_damage_waiting()}</OverlayNotice>
          : <CarDamageDiagram damage={damage} className="h-full w-full" />}
    </OverlayPanel>
  );
}

const ERS_MODE_STYLE = {
  none: { label: m.f1live_ers_mode_none, color: "var(--telemetry-ers-mode-none)" },
  medium: { label: m.f1live_ers_mode_medium, color: "var(--telemetry-ers-mode-medium)" },
  hotlap: { label: m.f1live_ers_mode_hotlap, color: "var(--telemetry-ers-mode-hotlap)" },
  overtake: { label: m.f1live_ers_mode_overtake, color: "var(--telemetry-ers-mode-overtake)" },
  boost: { label: m.live_boost, color: "var(--telemetry-ers-mode-overtake)" },
} as const;

type OverlayErsData = NonNullable<OverlayData["ers"]>;

const kj = (joules: number | undefined) => formatOverlayFixed(joules === undefined ? undefined : joules / 1000, 0);

function drsLabel(ers: OverlayErsData): string {
  if (ers.drsActive) return m.streaming_drs_open();
  if (ers.drsAvailable) return m.streaming_drs_available();
  return ers.drsActive === false || ers.drsAvailable === false ? m.streaming_drs_closed() : DASH;
}

function drsClassName(ers: OverlayErsData): string {
  if (ers.drsActive) return "border-app-accent bg-app-accent text-app-on-filled";
  return ers.drsAvailable ? "border-app-accent text-app-accent" : "border-app-border text-app-text-dim";
}

function ErsModeBadge({ mode }: { mode: OverlayErsData["mode"] }) {
  const style = mode ? ERS_MODE_STYLE[mode] : undefined;
  return (
    <span className="rounded border px-2.5 py-1 text-app-label font-bold uppercase" style={{ color: style?.color ?? "var(--app-text-dim)", borderColor: style?.color ?? "var(--app-border)" }}>
      {style?.label() ?? DASH}
    </span>
  );
}

function ErsBattery({ ers, chargeColor }: { ers: OverlayErsData; chargeColor: string }) {
  if (ers.format2026) return <OverlayStat label={m.streaming_battery()} value={kj(ers.storeJ)} unit="kJ" valueClassName="text-5xl" />;
  const value = ers.storePct === undefined ? DASH : Math.round(ers.storePct);
  return <OverlayStat label={m.streaming_battery()} value={value} unit="%" color={chargeColor} valueClassName="text-5xl" />;
}

export function ErsWidget({ data }: { data: OverlayData }) {
  const ers = data.ers;
  if (!ers) return <OverlayPanel title={m.streaming_ers_title()}><OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice></OverlayPanel>;
  const chargeColor = ers.storePct === undefined ? "var(--app-text-dim)" : severityRangeColor(100 - ers.storePct, [50, 80, 90]);
  return (
    <OverlayPanel title={m.streaming_ers_title()} bodyClassName="flex flex-col justify-between gap-3 p-3">
      <div className="flex items-end justify-between gap-3">
        <ErsBattery ers={ers} chargeColor={chargeColor} />
        <div className="flex shrink-0 items-center gap-2">
          <ErsModeBadge mode={ers.mode} />
          <span className={cn("rounded border px-2.5 py-1 text-app-label font-bold uppercase", drsClassName(ers))}>
            {m.streaming_drs()} {drsLabel(ers)}
          </span>
        </div>
      </div>
      {!ers.format2026 && <OverlayMeter label={m.streaming_battery()} value={ers.storePct} color={chargeColor} className="h-2.5" />}
      <div className="grid grid-cols-2 gap-3 border-t border-app-border pt-3">
        <OverlayStat label={m.streaming_deployed()} value={kj(ers.deployedJ)} unit="kJ" valueClassName="text-app-heading" />
        <OverlayStat label={m.streaming_harvested()} value={kj(ers.harvestedJ)} unit="kJ" valueClassName="text-app-heading" />
      </div>
    </OverlayPanel>
  );
}
