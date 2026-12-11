import { cn } from "@raceiq/frontend-pure/class-names";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import { severityColor, severityRangeColor } from "@raceiq/scene-3d/colors";
import type { OverlayConfig } from "@/lib/streaming-config";
import type { OverlayCorner, OverlayData } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { isUndamaged } from "@/lib/car-damage";
import { CarDamageDiagram } from "../../telemetry/CarDamageDiagram";
import { WheelCard } from "../../telemetry/WheelCard";
import { DASH, OverlayMeter, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";

const AXLES: readonly (readonly [OverlayCorner, OverlayCorner])[] = [["fl", "fr"], ["rl", "rr"]];
const IDLE_WHEEL = { state: "idle" as const, slipRatio: 0 };
const FALLBACK_THRESHOLDS_C = { cold: 75, warm: 115, hot: 150 };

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
        temperatureReadings={[{ kind: "surface", value: state.tempC ?? null }]}
        carcassBands={[null, null, null]}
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
  const pressure = (corner: OverlayCorner) => {
    const psi = tires!.wheels[corner].pressurePsi;
    return <span className="self-center font-mono text-app-label tabular-nums text-app-text-muted">{psi === undefined ? DASH : `${psi.toFixed(1)} psi`}</span>;
  };
  return (
    <OverlayPanel title={m.streaming_tires_title()} meta={tires?.compound}>
      {!tires ? <OverlayNotice>{m.streaming_tires_waiting()}</OverlayNotice> : (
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

export function FuelWidget({ data }: { data: OverlayData }) {
  const fuel = data.fuel;
  const fillPct = fuel?.fillRatio === undefined ? undefined : fuel.fillRatio * 100;
  const laps = fuel?.lapsRemaining;
  const lapsColor = laps === undefined || laps >= 5 ? undefined : severityColor(laps < 1.5 ? 3 : laps < 3 ? 2 : 1);
  const levelColor = fillPct === undefined ? "var(--app-accent)" : severityRangeColor(100 - fillPct, [70, 85, 92]);
  const limitedBy = fuel?.limitedBy === "fuel" ? m.streaming_pit_limited_fuel() : fuel?.limitedBy === "tires" ? m.streaming_pit_limited_tires() : undefined;
  return (
    <OverlayPanel title={m.streaming_fuel_title()} meta={limitedBy}>
      {!fuel ? <OverlayNotice>{m.streaming_fuel_waiting()}</OverlayNotice> : (
        <div className="flex h-full flex-col justify-between gap-3 p-3">
          <div className="flex items-end justify-between gap-4">
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono text-5xl font-bold leading-none tabular-nums">{fuel.amount.toFixed(1)}</span>
              <span className="text-app-subtext font-medium text-app-text-muted">{fuel.unit}</span>
            </div>
            {fillPct !== undefined && fuel.unit !== "%" && <span className="font-mono text-app-detail tabular-nums text-app-text-secondary">{Math.round(fillPct)}%</span>}
          </div>
          <OverlayMeter label={m.streaming_fuel_title()} value={fillPct} color={levelColor} className="h-2.5" />
          <div className="grid grid-cols-3 gap-3 border-t border-app-border pt-3">
            <OverlayStat label={m.streaming_fuel_per_lap()} value={fuel.perLap === undefined ? DASH : fuel.perLap.toFixed(2)} unit={fuel.perLap === undefined ? undefined : fuel.unit} valueClassName="text-app-heading" />
            <OverlayStat label={m.streaming_fuel_laps_left()} value={fuel.lapsRemaining === undefined ? DASH : fuel.lapsRemaining.toFixed(1)} color={lapsColor} valueClassName="text-app-heading" />
            <OverlayStat label={m.streaming_pit_in()} value={fuel.pitInLaps === undefined ? DASH : fuel.pitInLaps.toFixed(1)} unit={fuel.pitInLaps === undefined ? undefined : m.streaming_laps_unit()} valueClassName="text-app-heading" />
          </div>
        </div>
      )}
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

export function ErsWidget({ data }: { data: OverlayData }) {
  const ers = data.ers;
  if (!ers) return <OverlayPanel title={m.streaming_ers_title()}><OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice></OverlayPanel>;
  const kj = (joules: number | undefined) => joules === undefined ? DASH : (joules / 1000).toFixed(0);
  const mode = ers.mode ? ERS_MODE_STYLE[ers.mode] : undefined;
  const chargeColor = ers.storePct === undefined ? "var(--app-text-dim)" : severityRangeColor(100 - ers.storePct, [50, 80, 90]);
  const drsLabel = ers.drsActive ? m.streaming_drs_open() : ers.drsAvailable ? m.streaming_drs_available() : ers.drsActive === false || ers.drsAvailable === false ? m.streaming_drs_closed() : DASH;
  return (
    <OverlayPanel title={m.streaming_ers_title()} bodyClassName="flex flex-col justify-between gap-3 p-3">
      <div className="flex items-end justify-between gap-3">
        <OverlayStat
          label={m.streaming_battery()}
          value={ers.format2026 ? kj(ers.storeJ) : ers.storePct === undefined ? DASH : Math.round(ers.storePct)}
          unit={ers.format2026 ? "kJ" : "%"}
          color={ers.format2026 ? undefined : chargeColor}
          valueClassName="text-5xl"
        />
        <div className="flex shrink-0 items-center gap-2">
          <span className="rounded border px-2.5 py-1 text-app-label font-bold uppercase" style={{ color: mode?.color ?? "var(--app-text-dim)", borderColor: mode?.color ?? "var(--app-border)" }}>{mode?.label() ?? DASH}</span>
          <span className={cn("rounded border px-2.5 py-1 text-app-label font-bold uppercase",
            ers.drsActive ? "border-app-accent bg-app-accent text-app-on-filled" : ers.drsAvailable ? "border-app-accent text-app-accent" : "border-app-border text-app-text-dim")}>
            {m.streaming_drs()} {drsLabel}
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
