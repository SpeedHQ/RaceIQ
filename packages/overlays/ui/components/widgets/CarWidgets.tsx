import { cn } from "@raceiq/frontend-pure/class-names";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import { severityColor, severityRangeColor } from "@raceiq/scene-3d/colors";
import { brakeTempColor, tireTempColor } from "@raceiq/scene-3d/vehicle-dynamics";
import { formatClock } from "../../lib/overlay-widgets/timing-common";
import { formatFuelCapacity, formatPressure, fuelForDisplay, temperatureReadings, type DisplayFuel } from "./widget-format";
import type { OverlayConfig } from "../../lib/streaming-config";
import type { OverlayCorner, OverlayData } from "../../lib/streaming-data";
import { isUndamaged } from "@raceiq/frontend-pure/car-damage";
import { DASH, formatOverlayFixed, OverlayLabel, OverlayMeter, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";
import { m } from "@raceiq/client-platform/messages";
import { CarDamageDiagram } from "@raceiq/client-ui/car-damage-diagram";

const AXLES: readonly (readonly [OverlayCorner, OverlayCorner])[] = [["fl", "fr"], ["rl", "rr"]];
const FALLBACK_THRESHOLDS_C = { cold: 75, warm: 115, hot: 150 };

type OverlayTiresData = NonNullable<OverlayData["tires"]>;
type OverlayWheelData = OverlayTiresData["wheels"][OverlayCorner];
type TireThresholds = NonNullable<OverlayTiresData["thresholdsC"]>;

const TIRE_READING_LABEL = { surface: m.label_surface, core: m.label_core, carcass: m.label_carcass } as const;

function TireRow({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2 text-app-label leading-tight">
      <span className="truncate text-app-text-muted">{label}</span>
      <span className="font-mono font-semibold tabular-nums whitespace-nowrap" style={color ? { color } : undefined}>{value}</span>
    </div>
  );
}

/** Surface fills the tread, carcass sits inside it and core in the middle; the outermost reported band fills the tire. */
function TireShape({ wheel, thresholds }: { wheel: OverlayWheelData; thresholds: TireThresholds }) {
  const carcass = wheel.carcassBandsC ?? (wheel.carcassTempC === undefined ? undefined : [wheel.carcassTempC]);
  const color = (celsius: number) => tireTempColor(celsius, thresholds);
  return (
    <div aria-hidden="true" className="relative w-13 shrink-0 overflow-hidden border border-app-border bg-app-surface-alt" style={wheel.tempC === undefined ? undefined : { backgroundColor: color(wheel.tempC) }}>
      {carcass && (
        <div className={cn("absolute inset-x-0 flex gap-px", wheel.tempC === undefined ? "inset-y-0" : "inset-y-[12%]")}>
          {carcass.map((celsius, index) => <span key={index} className="flex-1" style={{ backgroundColor: color(celsius) }} />)}
        </div>
      )}
      {wheel.coreTempC !== undefined && (
        <div className={cn("absolute", wheel.tempC === undefined && !carcass ? "inset-0" : "inset-x-[22%] inset-y-[28%] border border-app-bg")} style={{ backgroundColor: color(wheel.coreTempC) }} />
      )}
    </div>
  );
}

function TireGauge({ corner, wheel, thresholds, outerSide, unit }: { corner: OverlayCorner; wheel: OverlayWheelData; thresholds: TireThresholds; outerSide: "left" | "right"; unit: OverlayConfig["unit"] }) {
  const degrees = (celsius: number) => convertTemp(celsius, unit === "imperial" ? "F" : "C", "C").toFixed(0);
  const [primary, ...others] = temperatureReadings(wheel);
  const hasOtherBands = others.length > 0 || wheel.carcassBandsC !== undefined;
  const primaryLabel = hasOtherBands ? TIRE_READING_LABEL[primary?.kind as keyof typeof TIRE_READING_LABEL] : m.analyse_wheels_temp;
  return (
    <div role="group" aria-label={corner.toUpperCase()} className={cn("flex min-h-0 min-w-0 gap-2.5", outerSide === "right" && "flex-row-reverse")}>
      <TireShape wheel={wheel} thresholds={thresholds} />
      <div className="flex min-w-0 flex-1 flex-col justify-center gap-px">
        {primary && (
          <div className={cn("mb-0.5", outerSide === "right" && "text-right")}>
            <OverlayLabel>{primaryLabel()}</OverlayLabel>
            <div className="font-mono text-app-visualization-emphasis font-semibold leading-none tabular-nums" style={primary.value === null ? undefined : { color: tireTempColor(primary.value, thresholds) }}>
              {primary.value === null ? DASH : `${degrees(primary.value)}°`}
            </div>
          </div>
        )}
        {others.map(({ kind, value }) => value === null ? null : (
          <TireRow key={kind} label={TIRE_READING_LABEL[kind as keyof typeof TIRE_READING_LABEL]()} value={`${degrees(value)}°`} color={tireTempColor(value, thresholds)} />
        ))}
        {wheel.carcassBandsC && <TireRow label={m.label_carcass()} value={wheel.carcassBandsC.map(degrees).join(" ")} />}
        {wheel.brakeTempC !== undefined && <TireRow label={m.streaming_brake()} value={`${degrees(wheel.brakeTempC)}°`} color={brakeTempColor(wheel.brakeTempC, corner.startsWith("r"))} />}
        {wheel.pressure && <TireRow label={m.analyse_wheels_pressure()} value={formatPressure(wheel.pressure)} />}
        {wheel.healthPct !== undefined && <TireRow label={m.streaming_health()} value={`${Math.round(wheel.healthPct)}%`} />}
      </div>
    </div>
  );
}

export function TiresWidget({ data, unit }: { data: OverlayData; unit: OverlayConfig["unit"] }) {
  const tires = data.tires;
  const thresholds = tires?.thresholdsC ?? FALLBACK_THRESHOLDS_C;
  const lastPit = tires?.lastPitUnchangedForMs === undefined ? undefined
    : m.streaming_tires_last_pit({ age: formatClock(tires.lastPitUnchangedForMs / 1000) });
  const meta = lastPit === undefined ? tires?.compound : <>{tires?.compound && <span>{tires.compound}</span>}<span>{lastPit}</span></>;
  return (
    <OverlayPanel title={m.streaming_tires_title()} meta={meta}>
      {data.tiresDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : !tires ? <OverlayNotice>{m.streaming_tires_waiting()}</OverlayNotice> : (
        <div className="grid h-full grid-cols-2 grid-rows-2 gap-x-5 gap-y-2.5 p-3">
          {AXLES.flat().map((corner) => (
            <TireGauge key={corner} corner={corner} wheel={tires.wheels[corner]} thresholds={thresholds} outerSide={corner.endsWith("l") ? "left" : "right"} unit={unit} />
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
          {fuel.capacity !== undefined && <span>{m.overlays_car_fuel_capacity()} {formatFuelCapacity(fuel)}</span>}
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

type DrsState = { drsActive?: boolean; drsAvailable?: boolean };

function drsLabel(ers: DrsState): string {
  if (ers.drsActive) return m.streaming_drs_open();
  if (ers.drsAvailable) return m.streaming_drs_available();
  return ers.drsActive === false || ers.drsAvailable === false ? m.streaming_drs_closed() : DASH;
}

function drsClassName(ers: DrsState): string {
  if (ers.drsActive) return "border-app-accent bg-app-accent text-app-on-filled";
  return ers.drsAvailable ? "border-app-accent text-app-accent" : "border-app-border text-app-text-dim";
}

function ErsModeBadge({ mode }: { mode: OverlayErsData["mode"] }) {
  const style = mode ? ERS_MODE_STYLE[mode] : undefined;
  return (
    <span className="border px-2.5 py-1 text-app-label font-bold uppercase" style={{ color: style?.color ?? "var(--app-text-dim)", borderColor: style?.color ?? "var(--app-border)" }}>
      {style?.label() ?? DASH}
    </span>
  );
}

function ErsBattery({ ers, chargeColor }: { ers: OverlayErsData; chargeColor: string }) {
  if (ers.format2026) return <OverlayStat label={m.streaming_battery()} value={kj(ers.storeJ)} unit="kJ" valueClassName="text-5xl" />;
  const value = ers.storePct === undefined ? DASH : Math.round(ers.storePct);
  return <OverlayStat label={m.streaming_battery()} value={value} unit="%" color={chargeColor} valueClassName="text-5xl" />;
}

function chargeSeverityColor(percent: number | undefined): string {
  return percent === undefined ? "var(--app-text-dim)" : severityRangeColor(100 - percent, [50, 80, 90]);
}

function HybridPanel({ hybrid }: { hybrid: NonNullable<OverlayData["hybrid"]> }) {
  const percent = (value: number | undefined) => value === undefined ? DASH : Math.round(value);
  const batteryColor = chargeSeverityColor(hybrid.batteryPct);
  return (
    <OverlayPanel title={m.streaming_ers_title()} bodyClassName="flex flex-col justify-between gap-2 p-3">
      <OverlayStat label={m.streaming_battery()} value={percent(hybrid.batteryPct)} unit="%" color={batteryColor} valueClassName="text-4xl" />
      <OverlayMeter label={m.streaming_battery()} value={hybrid.batteryPct} color={batteryColor} className="h-2.5 shrink-0" />
      <div className="grid grid-cols-2 gap-3 border-t border-app-border pt-2">
        <OverlayStat label={m.streaming_virtual_energy()} value={percent(hybrid.virtualEnergyPct)} unit="%" valueClassName="text-app-heading" />
        <OverlayStat label={m.lmu_channel_diagnostics_regen_kw()} value={formatOverlayFixed(hybrid.regenKw, 0)} unit="kW" valueClassName="text-app-heading" />
      </div>
    </OverlayPanel>
  );
}

export function ErsWidget({ data }: { data: OverlayData }) {
  const ers = data.ers;
  if (data.hybrid) return <HybridPanel hybrid={data.hybrid} />;
  if (!ers) return <OverlayPanel title={m.streaming_ers_title()}><OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice></OverlayPanel>;
  const chargeColor = chargeSeverityColor(ers.storePct);
  return (
    <OverlayPanel title={m.streaming_ers_title()} bodyClassName="flex flex-col justify-between gap-3 p-3">
      <div className="flex items-end justify-between gap-3">
        <ErsBattery ers={ers} chargeColor={chargeColor} />
        <div className="flex shrink-0 items-center gap-2">
          <ErsModeBadge mode={ers.mode} />
          <span className={cn("border px-2.5 py-1 text-app-label font-bold uppercase", drsClassName(ers))}>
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

const PILL = "border-2 px-4 py-2 text-2xl font-bold uppercase leading-none";

function InterventionPill({ label, active }: { label: string; active: boolean | undefined }) {
  if (active === undefined) return null;
  return (
    <span className={cn(PILL, active ? "border-(--severity-caution) bg-(--severity-caution) text-app-on-filled" : "border-app-border text-app-text-dim")}>
      {label}
    </span>
  );
}

export function ElectronicsWidget({ data }: { data: OverlayData }) {
  const e = data.electronics;
  if (!e) return <OverlayPanel title={m.streaming_electronics_title()}><OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice></OverlayPanel>;
  const hasDrs = e.drsActive !== undefined || e.drsAvailable !== undefined;
  return (
    <OverlayPanel title={m.streaming_electronics_title()} bodyClassName="flex flex-col justify-between gap-3 p-3">
      <div className="grid grid-cols-3 gap-3">
        <OverlayStat label={m.streaming_tc()} value={e.tcLevel ?? DASH} valueClassName="text-5xl" />
        <OverlayStat label={m.streaming_tc_cut()} value={e.tcCut ?? DASH} valueClassName="text-5xl" />
        <OverlayStat label={m.streaming_abs()} value={e.absLevel ?? DASH} valueClassName="text-5xl" />
      </div>
      <div className="flex items-end justify-between gap-3 border-t border-app-border pt-3">
        <div className="flex items-center gap-2">
          <InterventionPill label={m.streaming_tc()} active={e.tcActive} />
          <InterventionPill label={m.streaming_abs()} active={e.absActive} />
          {hasDrs && <span className={cn(PILL, drsClassName(e))}>{m.streaming_drs()} {drsLabel(e)}</span>}
        </div>
        {e.batteryPct !== undefined && (
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <OverlayStat label={m.streaming_battery()} value={Math.round(e.batteryPct)} unit="%" valueClassName="text-app-heading" />
            <OverlayMeter label={m.streaming_battery()} value={e.batteryPct} color="var(--app-accent)" className="h-2.5" />
          </div>
        )}
      </div>
    </OverlayPanel>
  );
}
