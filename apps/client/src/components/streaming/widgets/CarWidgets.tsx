import { cn } from "@raceiq/frontend-pure/class-names";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import { severityColor, severityRangeColor } from "@raceiq/scene-3d/colors";
import { tireTempColor } from "@raceiq/scene-3d/vehicle-dynamics";
import type { OverlayConfig } from "@/lib/streaming-config";
import { OVERLAY_CORNERS, type OverlayCorner, type OverlayData } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { CarDamageDiagram, damageColor } from "../../f1/CarDamageDiagram";
import { DASH, OverlayLabel, OverlayMeter, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";

const CORNER_LABELS: Record<OverlayCorner, () => string> = {
  fl: m.streaming_tire_fl,
  fr: m.streaming_tire_fr,
  rl: m.streaming_tire_rl,
  rr: m.streaming_tire_rr,
};

export function TiresWidget({ data, unit }: { data: OverlayData; unit: OverlayConfig["unit"] }) {
  const tires = data.tires;
  const tempUnit = unit === "imperial" ? "F" : "C";
  const temp = (celsius: number | undefined) => celsius === undefined ? DASH : Math.round(convertTemp(celsius, tempUnit, "C"));
  return (
    <OverlayPanel title={m.streaming_tires_title()} meta={tires?.compound}>
      {!tires ? <OverlayNotice>{m.streaming_tires_waiting()}</OverlayNotice> : (
        <div className="grid h-full grid-cols-2 grid-rows-2 gap-2 p-2.5">
          {OVERLAY_CORNERS.map((corner) => {
            const wheel = tires.wheels[corner];
            const tempColor = wheel.tempC === undefined || !tires.thresholdsC ? undefined : tireTempColor(wheel.tempC, tires.thresholdsC);
            const healthColor = wheel.healthPct === undefined ? "var(--app-text-dim)" : severityRangeColor(100 - wheel.healthPct, [30, 50, 70]);
            return (
              <div key={corner} className="flex min-w-0 flex-col justify-between rounded border border-app-border bg-app-surface p-2.5">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-app-label font-bold text-app-text-secondary">{CORNER_LABELS[corner]()}</span>
                  <span className="font-mono text-app-label tabular-nums text-app-text-muted">{wheel.pressurePsi === undefined ? DASH : `${wheel.pressurePsi.toFixed(1)} psi`}</span>
                </div>
                <div className="flex items-baseline gap-1">
                  <span className="font-mono text-app-visualization-emphasis font-bold leading-none tabular-nums" style={tempColor ? { color: tempColor } : undefined}>{temp(wheel.tempC)}</span>
                  <span className="text-app-label text-app-text-muted">°{tempUnit}</span>
                </div>
                <div>
                  <div className="mb-1 flex items-baseline justify-between">
                    <OverlayLabel>{m.streaming_health()}</OverlayLabel>
                    <span className="font-mono text-app-label font-semibold tabular-nums" style={{ color: healthColor }}>{wheel.healthPct === undefined ? DASH : `${Math.round(wheel.healthPct)}%`}</span>
                  </div>
                  <OverlayMeter label={m.streaming_health()} value={wheel.healthPct} color={healthColor} />
                </div>
                <div className="flex items-baseline justify-between font-mono text-app-caption tabular-nums text-app-text-muted">
                  <span className="font-sans uppercase tracking-(--tracking-app-label)">{m.streaming_brake_temp()}</span>
                  <span>{wheel.brakeTempC === undefined ? DASH : `${temp(wheel.brakeTempC)}°${tempUnit}`}</span>
                </div>
              </div>
            );
          })}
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

const DAMAGE_LABELS: Record<string, () => string> = {
  f1live_damage_fl_wing: m.f1live_damage_fl_wing,
  f1live_damage_fr_wing: m.f1live_damage_fr_wing,
  f1live_damage_rear_wing: m.f1live_damage_rear_wing,
  f1live_damage_floor: m.f1live_damage_floor,
  f1live_damage_diffuser: m.f1live_damage_diffuser,
  f1live_damage_sidepod: m.f1live_damage_sidepod,
  streaming_damage_front: m.streaming_damage_front,
  streaming_damage_rear: m.streaming_damage_rear,
  streaming_damage_left: m.streaming_damage_left,
  streaming_damage_right: m.streaming_damage_right,
  streaming_damage_centre: m.streaming_damage_centre,
};

function BodyDamageDiagram({ pct }: { pct: (semanticId: string) => number | undefined }) {
  return (
    <svg viewBox="0 0 100 200" className="h-full w-28 shrink-0" aria-hidden="true">
      <rect x="18" y="28" width="12" height="28" rx="3" fill="var(--app-surface-alt)" stroke="var(--app-border)" />
      <rect x="70" y="28" width="12" height="28" rx="3" fill="var(--app-surface-alt)" stroke="var(--app-border)" />
      <rect x="18" y="144" width="12" height="28" rx="3" fill="var(--app-surface-alt)" stroke="var(--app-border)" />
      <rect x="70" y="144" width="12" height="28" rx="3" fill="var(--app-surface-alt)" stroke="var(--app-border)" />
      <rect x="26" y="10" width="48" height="180" rx="14" fill="var(--app-surface)" stroke="var(--app-border)" strokeWidth="1.5" />
      <path d="M30 38 V24 Q30 14 40 14 H60 Q70 14 70 24 V38 Z" fill={damageColor(pct("damage.car-damage-front"))} />
      <path d="M30 162 V176 Q30 186 40 186 H60 Q70 186 70 176 V162 Z" fill={damageColor(pct("damage.car-damage-rear"))} />
      <rect x="29" y="44" width="7" height="112" rx="3" fill={damageColor(pct("damage.car-damage-left"))} />
      <rect x="64" y="44" width="7" height="112" rx="3" fill={damageColor(pct("damage.car-damage-right"))} />
      <rect x="39" y="66" width="22" height="68" rx="5" fill={damageColor(pct("damage.car-damage-centre"))} />
      <path d="M37 60 L40 44 H60 L63 60 Z M37 140 L40 156 H60 L63 140 Z" fill="var(--app-bg)" stroke="var(--app-border)" />
    </svg>
  );
}

export function DamageWidget({ data }: { data: OverlayData }) {
  const pct = (semanticId: string) => data.damage.find((row) => row.semanticId === semanticId)?.pct;
  const f1 = data.damage.some((row) => row.semanticId === "damage.front-left-wing-damage");
  return (
    <OverlayPanel title={m.streaming_damage_title()}>
      {data.damageDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : data.damageDataStatus === "waiting" ? <OverlayNotice>{m.streaming_damage_waiting()}</OverlayNotice>
          : (
            <div className="flex h-full items-stretch gap-4 p-3">
              {f1 ? <CarDamageDiagram className="h-full w-28 shrink-0" damage={{
                frontLeftWingPct: pct("damage.front-left-wing-damage"),
                frontRightWingPct: pct("damage.front-right-wing-damage"),
                rearWingPct: pct("damage.rear-wing-damage"),
                floorPct: pct("damage.floor-damage"),
                diffuserPct: pct("damage.diffuser-damage"),
                sidepodPct: pct("damage.sidepod-damage"),
              }} /> : <BodyDamageDiagram pct={pct} />}
              <div className="flex min-w-0 flex-1 flex-col justify-center gap-3">
                {data.damage.map(({ semanticId, labelKey, pct: value }) => (
                  <div key={semanticId}>
                    <div className="mb-1 flex items-baseline justify-between gap-3">
                      <span className="truncate text-app-detail text-app-text-secondary">{DAMAGE_LABELS[labelKey]?.() ?? DASH}</span>
                      <span className="font-mono text-app-detail font-bold tabular-nums" style={{ color: damageColor(value) }}>{value === undefined ? DASH : value === 0 ? m.f1live_damage_ok() : `${value}%`}</span>
                    </div>
                    <OverlayMeter label={DAMAGE_LABELS[labelKey]?.()} value={value} color={damageColor(value)} />
                  </div>
                ))}
              </div>
            </div>
          )}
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
