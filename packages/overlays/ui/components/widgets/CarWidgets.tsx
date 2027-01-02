import type { ReactNode } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { severityColor, severityRangeColor } from "@raceiq/scene-3d/colors";
import { formatClock } from "../../lib/overlay-widgets/timing-common";
import { formatPressureValue, fuelForDisplay, temperatureReadings } from "./widget-format";
import type { OverlayConfig } from "../../lib/streaming-config";
import type { OverlayCorner, OverlayData } from "../../lib/streaming-data";
import { DASH, formatOverlayFixed, OverlayMeter, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";
import { m } from "@raceiq/client-platform/messages";
import { CarDamageDiagram } from "@raceiq/client-ui/car-damage-diagram";
import { FitToViewport } from "@raceiq/client-ui/FitToViewport";
import { WheelTile } from "@raceiq/client-ui/wheel-card";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import { FuelReadout } from "@raceiq/race-strategy/ui";

const FALLBACK_THRESHOLDS_C = { cold: 75, warm: 115, hot: 150 };

const CORNERS: readonly OverlayCorner[] = ["fl", "fr", "rl", "rr"];
const NO_CARCASS_BANDS = [null, null, null] as const;

function TireCorner({ corner, tires, unit }: { corner: OverlayCorner; tires: NonNullable<OverlayData["tires"]>; unit: OverlayConfig["unit"] }) {
  const wheel = tires.wheels[corner];
  const outerSide = corner.endsWith("l") ? "left" : "right";
  const tempUnit = unit === "imperial" ? "F" : "C";
  return (
    <WheelTile
      label={corner.toUpperCase()}
      temperatureReadings={temperatureReadings(wheel, outerSide)}
      carcassBands={wheel.carcassBandsC ?? NO_CARCASS_BANDS}
      outerSide={outerSide}
      thresholds={tires.thresholdsC ?? FALLBACK_THRESHOLDS_C}
      tempFn={(celsius) => convertTemp(celsius, tempUnit, "C")}
      tempUnit={tempUnit}
      brakeTempC={wheel.brakeTempC}
      healthPct={wheel.healthPct}
      pressure={wheel.pressure && { value: formatPressureValue(wheel.pressure), unit: wheel.pressure.unit }}
    />
  );
}

export function TiresWidget({ data, unit }: { data: OverlayData; unit: OverlayConfig["unit"] }) {
  const tires = data.tires;
  return (
    <OverlayPanel>
      {data.tiresDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : !tires ? <OverlayNotice>{m.streaming_tires_waiting()}</OverlayNotice> : (
        <FitToViewport padding={4} maxScale={5}>
          <div className="grid w-max grid-cols-2 gap-x-3 gap-y-2">
            {CORNERS.map((corner) => <TireCorner key={corner} corner={corner} tires={tires} unit={unit} />)}
            {tires.lastPitUnchangedForMs !== undefined && <p className="col-span-2 text-center font-mono text-app-caption text-app-text-muted">{m.streaming_tires_last_pit({ age: formatClock(tires.lastPitUnchangedForMs / 1000) })}</p>}
          </div>
        </FitToViewport>
      )}
    </OverlayPanel>
  );
}

export const PIT_LIMIT_LABEL = { fuel: m.streaming_pit_limited_fuel, tires: m.streaming_pit_limited_tires } as const;

export function fuelLapsColor(laps: number | undefined): string | undefined {
  if (laps === undefined || laps >= 5) return undefined;
  return severityColor(laps < 1.5 ? 3 : laps < 3 ? 2 : 1);
}

export function FuelWidget({ data, unit }: { data: OverlayData; unit: OverlayConfig["unit"] }) {
  const fuel = data.fuel && fuelForDisplay(data.fuel, unit);
  return (
    <BarePanel label={m.streaming_fuel_title()} bodyClassName="[container-type:size]">
      {data.fuelDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : !fuel ? <OverlayNotice>{m.streaming_fuel_waiting()}</OverlayNotice> : (
        <div className="flex h-full items-center justify-center text-[length:min(16cqh,6.9cqw)]">
          <FuelReadout fuel={{ available: true, display: fuel }} perLap={fuel.perLap} lapsLeft={fuel.lapsRemaining} lapsColor={fuelLapsColor(fuel.lapsRemaining)} />
        </div>
      )}
    </BarePanel>
  );
}

/** Panel without a header bar; `label` names it for assistive technology. */
function BarePanel({ label, bodyClassName, children }: { label: string; bodyClassName?: string; children: ReactNode }) {
  return <section aria-label={label} className="h-full w-full"><OverlayPanel bodyClassName={bodyClassName}>{children}</OverlayPanel></section>;
}

export function DamageWidget({ data }: { data: OverlayData }) {
  const { damage, damageDataStatus } = data;
  return (
    <BarePanel label={m.streaming_damage_title()}>
      {damageDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : damageDataStatus === "waiting" || !damage ? <OverlayNotice>{m.streaming_damage_waiting()}</OverlayNotice>
          : <CarDamageDiagram damage={damage} fillPanel className="h-full w-full p-1" />}
    </BarePanel>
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

const PILL = "border-2 px-[0.5em] py-[0.35em] text-[1.3em] font-bold uppercase leading-none whitespace-nowrap";

function InterventionPill({ label, active }: { label: string; active: boolean | undefined }) {
  if (active === undefined) return null;
  return (
    <span className={cn(PILL, active ? "border-(--severity-caution) bg-(--severity-caution) text-app-on-filled" : "border-app-border text-app-text-dim")}>
      {label}
    </span>
  );
}

function ElectronicsLevel({ label, value }: { label: string; value: string | number | undefined }) {
  return (
    <div className="text-center leading-none">
      <div className="whitespace-nowrap text-[0.8em] font-semibold uppercase text-app-text-muted">{label}</div>
      <div className="mt-[0.1em] text-[2.6em] font-bold tabular-nums">{value ?? DASH}</div>
    </div>
  );
}

export function ElectronicsWidget({ data }: { data: OverlayData }) {
  const e = data.electronics;
  if (!e) return <BarePanel label={m.streaming_electronics_title()}><OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice></BarePanel>;
  const hasDrs = e.drsActive !== undefined || e.drsAvailable !== undefined;
  const wide = hasDrs || e.batteryPct !== undefined;
  return (
    <BarePanel label={m.streaming_electronics_title()} bodyClassName="[container-type:size]">
      <div className={cn("flex h-full items-center justify-around gap-[0.6em] px-[0.4em]", wide ? "text-[min(24cqh,4.2cqw)]" : "text-[min(24cqh,5.2cqw)]")}>
        <ElectronicsLevel label={m.streaming_tc()} value={e.tcLevel} />
        <ElectronicsLevel label={m.streaming_tc_cut()} value={e.tcCut} />
        <ElectronicsLevel label={m.streaming_abs()} value={e.absLevel} />
        <InterventionPill label={m.streaming_tc()} active={e.tcActive} />
        <InterventionPill label={m.streaming_abs()} active={e.absActive} />
        {hasDrs && <span className={cn(PILL, drsClassName(e))} title={drsLabel(e)}>{m.streaming_drs()}</span>}
        {e.batteryPct !== undefined && <ElectronicsLevel label={m.streaming_battery()} value={`${Math.round(e.batteryPct)}%`} />}
      </div>
    </BarePanel>
  );
}
