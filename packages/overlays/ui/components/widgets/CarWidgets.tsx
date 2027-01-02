import { ChevronsDown, ChevronsUp } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@raceiq/frontend-pure/class-names";
import { severityColor, severityRangeColor } from "@raceiq/scene-3d/colors";
import { formatClock } from "../../lib/overlay-widgets/timing-common";
import { formatPressureValue, fuelForDisplay, temperatureReadings } from "./widget-format";
import type { OverlayConfig } from "../../lib/streaming-config";
import { OVERLAY_CORNERS, type EnergyFlow, type OverlayCorner, type OverlayData } from "../../lib/streaming-data";
import { DASH, formatOverlayFixed, OverlayNotice, OverlayPanel } from "../overlay-ui";
import { m } from "@raceiq/client-platform/messages";
import { CarDamageDiagram } from "@raceiq/client-ui/car-damage-diagram";
import { FitToViewport } from "@raceiq/client-ui/FitToViewport";
import { WheelTile } from "@raceiq/client-ui/wheel-card";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import { FuelReadout } from "@raceiq/race-strategy/ui";

const FALLBACK_THRESHOLDS_C = { cold: 75, warm: 115, hot: 150 };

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
            {OVERLAY_CORNERS.map((corner) => <TireCorner key={corner} corner={corner} tires={tires} unit={unit} />)}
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

const ERS_PILL = "border px-[0.5em] py-[0.25em] text-[0.7em] font-bold uppercase leading-none whitespace-nowrap";

function ErsModeBadge({ mode }: { mode: OverlayErsData["mode"] }) {
  const style = mode ? ERS_MODE_STYLE[mode] : undefined;
  return (
    <span className={ERS_PILL} style={{ color: style?.color ?? "var(--app-text-dim)", borderColor: style?.color ?? "var(--app-border)" }}>
      {style?.label() ?? DASH}
    </span>
  );
}

function chargeSeverityColor(percent: number | undefined): string {
  return percent === undefined ? "var(--app-text-dim)" : severityRangeColor(100 - percent, [50, 80, 90]);
}

const ENERGY_FLOW = {
  deploying: { label: m.spectate_live_deploying, color: "var(--status-warning)", icon: ChevronsDown, direction: "[animation-direction:reverse]" },
  harvesting: { label: m.spectate_live_harvesting, color: "var(--status-success)", icon: ChevronsUp, direction: "" },
} as const;
const FLOW_STRIPES = "repeating-linear-gradient(115deg, transparent 0 0.5em, rgb(0 0 0 / 0.45) 0.5em 1em)";

/** F1 25 sends the charge less often than frames arrive, so a direction holds until the next change is overdue. */
const FLOW_HOLD_MS = 500;

function useStoreFlow(storeJ: number | undefined): EnergyFlow | undefined {
  const [flow, setFlow] = useState<EnergyFlow>();
  const last = useRef(storeJ);
  useEffect(() => {
    const before = last.current;
    last.current = storeJ;
    if (before !== undefined && storeJ !== undefined && before !== storeJ) setFlow(storeJ > before ? "harvesting" : "deploying");
    const timer = setTimeout(() => setFlow(undefined), FLOW_HOLD_MS);
    return () => clearTimeout(timer);
  }, [storeJ]);
  return flow;
}

function EnergyBar({ label, percent, value, unit, flow }: { label: string; percent: number | undefined; value: string; unit: string; flow?: EnergyFlow }) {
  const moving = flow && ENERGY_FLOW[flow];
  const share = percent === undefined ? 0 : Math.max(0, Math.min(100, percent));
  return (
    <div role="img" aria-label={`${label}: ${value} ${unit}${moving ? `, ${moving.label()}` : ""}`} data-flow={flow} className="col-span-3 grid grid-cols-subgrid items-center">
      <span className="whitespace-nowrap text-[0.8em] text-app-text-secondary">{label}</span>
      <div className="h-[0.9em] overflow-hidden rounded-full bg-app-progress-track">
        <div className="h-full overflow-hidden rounded-full transition-[width] duration-100 ease-linear" style={{ width: `${share}%`, backgroundColor: chargeSeverityColor(percent) }}>
          {moving && <div className={cn("-ml-[2em] h-full w-[calc(100%+2em)] animate-[energy-flow_0.8s_linear_infinite] motion-reduce:animate-none", moving.direction)} style={{ backgroundImage: FLOW_STRIPES }} />}
        </div>
      </div>
      <span className="flex items-center justify-end gap-[0.15em] font-bold leading-none tabular-nums">
        {moving && <moving.icon aria-hidden="true" className="size-[0.9em]" style={{ color: moving.color }} />}
        {value} <span className="text-[0.7em] font-normal text-app-text-muted">{unit}</span>
      </span>
    </div>
  );
}

const ENERGY_GRID = "grid w-full grid-cols-[auto_minmax(0,1fr)_auto] gap-x-[0.6em] gap-y-[0.7em]";

const roundedPercent = (percent: number | undefined): string => percent === undefined ? DASH : String(Math.round(percent));

function EnergyFigure({ term, value, unit }: { term: string; value: string; unit: string }) {
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-[0.6em]">
      <dt className="min-w-0 truncate text-[0.8em] text-app-text-secondary">{term}</dt>
      <dd className="shrink-0 font-semibold tabular-nums">{value} <span className="text-[0.7em] text-app-text-muted">{unit}</span></dd>
    </div>
  );
}

function HybridEnergy({ hybrid }: { hybrid: NonNullable<OverlayData["hybrid"]> }) {
  return (
    <div className="flex h-full items-center px-[0.8em] text-[length:min(28cqh,5.8cqw)]">
      <div className={ENERGY_GRID}>
        <EnergyBar label={m.streaming_battery()} percent={hybrid.batteryPct} value={roundedPercent(hybrid.batteryPct)} unit="%" flow={hybrid.flow} />
        <EnergyBar label={m.streaming_energy()} percent={hybrid.virtualEnergyPct} value={roundedPercent(hybrid.virtualEnergyPct)} unit="%" />
      </div>
    </div>
  );
}

function ErsEnergy({ ers }: { ers: OverlayErsData }) {
  const flow = useStoreFlow(ers.storeJ);
  return (
    <div className="flex h-full flex-col justify-center gap-[0.6em] px-[0.8em] text-[length:min(19cqh,5.8cqw)]">
      <div className={ENERGY_GRID}>
        <EnergyBar label={m.streaming_battery()} percent={ers.storePct} value={ers.format2026 ? kj(ers.storeJ) : roundedPercent(ers.storePct)} unit={ers.format2026 ? "kJ" : "%"} flow={flow} />
      </div>
      <dl className="grid grid-cols-2 gap-[1em]">
        <EnergyFigure term={m.streaming_deployed()} value={kj(ers.deployedJ)} unit="kJ" />
        <EnergyFigure term={m.streaming_harvested()} value={kj(ers.harvestedJ)} unit="kJ" />
      </dl>
      <div className="flex items-center gap-[0.5em]">
        <ErsModeBadge mode={ers.mode} />
        <span className={cn(ERS_PILL, drsClassName(ers))}>{m.streaming_drs()} {drsLabel(ers)}</span>
      </div>
    </div>
  );
}

export function ErsWidget({ data: { ers, hybrid } }: { data: OverlayData }) {
  return (
    <BarePanel label={m.streaming_ers_title()} bodyClassName="[container-type:size]">
      {hybrid ? <HybridEnergy hybrid={hybrid} /> : ers ? <ErsEnergy ers={ers} /> : <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>}
    </BarePanel>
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
