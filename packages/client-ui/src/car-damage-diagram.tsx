import { useId, type ReactNode } from "react";
import { severityColor, severityRangeColor } from "@raceiq/scene-3d/colors";
import type { CarDamage, ClosedWheelDamage, ClosedWheelState, OpenWheelDamage, WheelKey } from "@raceiq/frontend-pure/car-damage";
import { cn } from "@raceiq/frontend-pure/class-names";
import { m } from "@raceiq/client-platform/messages";

type Scale = "percent" | "raw" | "fault";
type Reading = { value: number | undefined; scale: Scale };
interface ZonePaint { fill: string; fillOpacity?: number; stroke: string; strokeWidth: number; strokeOpacity?: number; strokeDasharray?: string; filter?: string }
type ZoneStyle = (reading: Reading) => ZonePaint;
type Row = { key: string; label: string; readings: readonly Reading[]; side: "left" | "right"; y: number; anchor?: readonly [number, number] };
type Chip = { key: string; label: string; reading?: Reading; color?: string };

const CENTER_X = 180;
const MIRROR = `matrix(-1 0 0 1 ${CENTER_X * 2} 0)`;
/** The car and its short labels, without the room the longer open-wheel labels need. */
const CLOSED_WHEEL_CONTENT = "18 20 324 262";
const LEFT_TEXT_X = 84;
const RIGHT_TEXT_X = 276;

function readingColor({ value, scale }: Reading): string {
  if (value === undefined) return "var(--status-unavailable)";
  if (scale === "percent") return severityRangeColor(value, [1, 30, 60]);
  // Raw Kunos magnitudes and fault flags have no documented severity scale: only damaged vs. clean is grounded.
  return value > 0 ? severityColor(scale === "fault" ? 3 : 2) : severityColor(0);
}

function formatReading({ value, scale }: Reading): string {
  if (value === undefined) return "—";
  if (value === 0) return m.f1live_damage_ok();
  if (scale === "fault") return m.damage_fault();
  if (scale === "percent") return `${Math.round(value)}%`;
  return value < 10 ? value.toFixed(1) : Math.round(value).toString();
}

const percent = (value: number | undefined): Reading => ({ value, scale: "percent" });
const raw = (value: number | undefined): Reading => ({ value, scale: "raw" });
const fault = (value: number | undefined): Reading => ({ value, scale: "fault" });

const WHEEL_KEYS: readonly WheelKey[] = ["fl", "fr", "rl", "rr"];
const CLOSED_WHEELS: readonly { key: WheelKey; x: number; y: number; side: "left" | "right" }[] = [
  { key: "fl", x: 117, y: 48, side: "left" },
  { key: "fr", x: 227, y: 48, side: "right" },
  { key: "rl", x: 117, y: 202, side: "left" },
  { key: "rr", x: 227, y: 202, side: "right" },
];

function wheelLabel(key: WheelKey): string {
  if (key === "fl") return m.damage_wheel_fl();
  if (key === "fr") return m.damage_wheel_fr();
  if (key === "rl") return m.damage_wheel_rl();
  return m.damage_wheel_rr();
}

function wheelStateLabel(state: ClosedWheelState | undefined): string | undefined {
  if (state === "flat") return m.damage_wheel_flat();
  if (state === "detached") return m.damage_wheel_detached();
  if (state === "ok") return m.f1live_damage_ok();
  return undefined;
}

/** Fill for one damage zone: clean parts stay calm, damaged parts light up. */
function zoneStyle(glowId: string): ZoneStyle {
  return (reading: Reading) => {
    const { value } = reading;
    if (value === undefined) return { fill: "var(--app-surface-alt)", stroke: "var(--app-border)", strokeWidth: 1, strokeDasharray: "3 2" };
    const color = readingColor(reading);
    return value > 0
      ? { fill: color, fillOpacity: 0.85, stroke: color, strokeWidth: 1.2, filter: `url(#${glowId})` }
      : { fill: color, fillOpacity: 0.16, stroke: color, strokeOpacity: 0.55, strokeWidth: 1 };
  };
}

const SHELL = { fill: "var(--app-surface-alt)", stroke: "var(--app-text-dim)", strokeWidth: 1.1, strokeLinejoin: "round" } as const;
const DETAIL = { fill: "var(--app-bg)", stroke: "var(--app-border)", strokeWidth: 1 } as const;
const WHEEL_IDLE = { fill: "var(--app-surface-alt)", stroke: "var(--app-text-dim)", strokeWidth: 1 } as const;

function Mirrored({ children }: { children: ReactNode }) {
  return <>{children}<g transform={MIRROR}>{children}</g></>;
}

function openWheelRows(damage: OpenWheelDamage): Row[] {
  const wheel = (corner: "fl" | "fr" | "rl" | "rr", label: string) => ({
    label: `${label} ${m.damage_tyre()} · ${m.damage_brake()}`,
    readings: [percent(damage.tyresPct?.[corner]), percent(damage.brakesPct?.[corner])],
  });
  return [
    { key: "frontLeftWing", label: m.f1live_damage_fl_wing(), readings: [percent(damage.frontLeftWingPct)], side: "left", y: 26, anchor: [142, 30] },
    { key: "fl", ...wheel("fl", m.damage_wheel_fl()), side: "left", y: 86, anchor: [112, 72] },
    { key: "sidepod", label: m.f1live_damage_sidepod(), readings: [percent(damage.sidepodPct)], side: "left", y: 150, anchor: [146, 156] },
    { key: "rl", ...wheel("rl", m.damage_wheel_rl()), side: "left", y: 212, anchor: [106, 220] },
    { key: "diffuser", label: m.f1live_damage_diffuser(), readings: [percent(damage.diffuserPct)], side: "left", y: 266, anchor: [162, 246] },
    { key: "frontRightWing", label: m.f1live_damage_fr_wing(), readings: [percent(damage.frontRightWingPct)], side: "right", y: 26, anchor: [218, 30] },
    { key: "fr", ...wheel("fr", m.damage_wheel_fr()), side: "right", y: 86, anchor: [248, 72] },
    { key: "floor", label: m.f1live_damage_floor(), readings: [percent(damage.floorPct)], side: "right", y: 150, anchor: [229, 176] },
    { key: "rr", ...wheel("rr", m.damage_wheel_rr()), side: "right", y: 212, anchor: [254, 220] },
    { key: "rearWing", label: m.f1live_damage_rear_wing(), readings: [percent(damage.rearWingPct)], side: "right", y: 266, anchor: [214, 266] },
  ];
}

function closedWheelRows(damage: ClosedWheelDamage): Row[] {
  return [
    { key: "front", label: m.streaming_damage_front(), readings: [raw(damage.front)], side: "left", y: 50, anchor: [150, 50] },
    { key: "left", label: m.streaming_damage_left(), readings: [raw(damage.left)], side: "left", y: 156, anchor: [133, 156] },
    { key: "rear", label: m.streaming_damage_rear(), readings: [raw(damage.rear)], side: "left", y: 262, anchor: [150, 256] },
    { key: "right", label: m.streaming_damage_right(), readings: [raw(damage.right)], side: "right", y: 156, anchor: [227, 156] },
    // Kunos reports centre alongside the four sides; it is not a body region of its own, so it has no anchor on the car.
    { key: "centre", label: m.streaming_damage_centre(), readings: [raw(damage.centre)], side: "right", y: 262 },
  ];
}

function OpenWheelCar({ damage, zone }: { damage: OpenWheelDamage; zone: ZoneStyle }) {
  const tyre = (corner: "fl" | "fr" | "rl" | "rr", x: number, y: number, w: number, h: number) => (
    <g key={corner}>
      <rect x={x} y={y} width={w} height={h} rx={w / 3.5} {...zone(percent(damage.tyresPct?.[corner]))} />
      <rect x={x + w / 2 - 2.5} y={y + h / 2 - 8} width="5" height="16" rx="2" {...zone(percent(damage.brakesPct?.[corner]))} />
    </g>
  );
  return (
    <g>
      <Mirrored>
        <path d="M134 64 L172 58 M134 80 L170 86 M134 210 L160 204 M134 228 L162 232" stroke="var(--app-text-dim)" strokeWidth="1.3" fill="none" />
      </Mirrored>
      {tyre("fl", 110, 50, 24, 42)}
      {tyre("fr", 226, 50, 24, 42)}
      {tyre("rl", 102, 196, 32, 46)}
      {tyre("rr", 226, 196, 32, 46)}
      <path d="M180 112 L152 114 Q134 118 132 134 L130 196 Q132 222 150 232 L180 236 L210 232 Q228 222 230 196 L228 134 Q226 118 208 114 Z" {...zone(percent(damage.floorPct))} />
      <path d="M180 234 L156 232 Q148 240 152 252 L180 254 L208 252 Q212 240 204 232 Z" {...zone(percent(damage.diffuserPct))} />
      <Mirrored>
        <path d="M168 110 Q152 112 145 122 Q140 130 140 142 L142 180 Q146 200 160 212 L168 216 Z" {...zone(percent(damage.sidepodPct))} />
      </Mirrored>
      <path d="M176 36 Q174 70 170 100 L167 122 L165 200 Q165 228 170 242 L180 246 L190 242 Q195 228 195 200 L193 122 L190 100 Q186 70 184 36 Z" {...SHELL} />
      <path d="M174 150 L180 214 L186 150" fill="none" stroke="var(--app-border)" strokeWidth="1" />
      <ellipse cx={CENTER_X} cy="128" rx="8.5" ry="17" {...DETAIL} />
      <path d="M170 118 Q180 102 190 118" fill="none" stroke="var(--app-text-muted)" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M178 20 L142 22 Q130 23 128 31 L128 38 Q142 40 178 36 Z" {...zone(percent(damage.frontLeftWingPct))} />
      <path d="M182 20 L218 22 Q230 23 232 31 L232 38 Q218 40 182 36 Z" {...zone(percent(damage.frontRightWingPct))} />
      <rect x="142" y="258" width="76" height="14" rx="3" {...zone(percent(damage.rearWingPct))} />
      <Mirrored>
        <rect x="139" y="254" width="4" height="22" rx="1.5" {...DETAIL} />
      </Mirrored>
    </g>
  );
}

function ClosedWheel({ state, x, y, side, glowId }: { state?: ClosedWheelState; x: number; y: number; side: "left" | "right"; glowId: string }) {
  const detached = state === "detached";
  const flat = state === "flat";
  const offset = detached ? (side === "left" ? -14 : 14) : 0;
  const paint = detached
    ? { fill: "var(--app-bg)", stroke: severityColor(3), strokeWidth: 1.4, strokeDasharray: "3 2" }
    : flat
      ? { fill: severityColor(2), fillOpacity: 0.78, stroke: severityColor(2), strokeWidth: 1.3, filter: `url(#${glowId})` }
      : WHEEL_IDLE;
  if (detached) {
    return (
      <g>
        <line x1={x + 8} y1={y + 21} x2={x + 8 + offset * 0.65} y2={y + 21} stroke={severityColor(3)} strokeWidth="1" strokeDasharray="2 2" />
        <rect x={x + offset} y={y} width="16" height="42" rx="5" {...paint} />
        <path d={`M${x + offset + 4} ${y + 16} L${x + offset + 12} ${y + 24} M${x + offset + 12} ${y + 16} L${x + offset + 4} ${y + 24}`} fill="none" stroke={severityColor(3)} strokeWidth="1.5" strokeLinecap="round" />
      </g>
    );
  }
  return (
    <g>
      <rect x={x} y={y} width="16" height="42" rx="5" {...paint} />
      {flat && <line x1={x + 4} y1={y + 21} x2={x + 12} y2={y + 21} stroke="var(--app-bg)" strokeWidth="2" strokeLinecap="round" />}
    </g>
  );
}

function ClosedWheelCar({ damage, zone, glowId }: { damage: ClosedWheelDamage; zone: ZoneStyle; glowId: string }) {
  const side = "M131 98 Q126 106 127 116 L127 214 Q129 222 134 224 L140 220 L140 102 Z";
  return (
    <g>
      <Mirrored>
        <path d="M180 24 Q148 24 136 36 Q128 46 128 70 L126 96 Q126 108 130 116 L130 200 Q126 210 126 228 L128 256 Q132 274 156 278 L180 278 Z" {...SHELL} strokeWidth="0" />
        <path d="M130 108 L122 104 Q118 104 119 110 L128 114" {...SHELL} />
      </Mirrored>
      <path d="M180 24 Q148 24 136 36 Q128 46 128 70 L126 96 Q126 108 130 116 L130 200 Q126 210 126 228 L128 256 Q132 274 156 278 L180 278 L204 278 Q228 274 232 256 L234 228 Q234 210 230 200 L230 116 Q234 108 234 96 L232 70 Q232 46 224 36 Q212 24 180 24 Z" fill="none" stroke={SHELL.stroke} strokeWidth={SHELL.strokeWidth} />
      <path d="M180 24 Q148 24 136 36 Q128 46 128 70 L128 82 Q154 76 180 76 Q206 76 232 82 L232 70 Q232 46 224 36 Q212 24 180 24 Z" {...zone(raw(damage.front))} />
      <path d="M180 230 Q154 230 128 234 L128 256 Q132 274 156 278 L204 278 Q228 274 232 256 L232 234 Q206 230 180 230 Z" {...zone(raw(damage.rear))} />
      <path d={side} {...zone(raw(damage.left))} />
      <g transform={MIRROR}><path d={side} {...zone(raw(damage.right))} /></g>
      <path d="M150 104 Q180 96 210 104 L204 130 Q180 126 156 130 Z" {...DETAIL} />
      <path d="M157 134 Q180 130 203 134 L203 184 Q180 188 157 184 Z" fill="var(--app-surface-alt)" stroke="var(--app-border)" strokeWidth="1" />
      <path d="M156 190 Q180 194 204 190 L210 212 Q180 218 150 212 Z" {...DETAIL} />
      {CLOSED_WHEELS.map(({ key, x, y, side }) => (
        <ClosedWheel key={key} state={damage.wheels?.[key]} x={x} y={y} side={side} glowId={glowId} />
      ))}
    </g>
  );
}

/**
 * Top-down car showing every native damage channel the game reports. Each
 * zone is tinted by its own channel; readings sit in aligned columns with
 * leader lines so the diagram stays legible at stream-overlay distance.
 */
export function CarDamageDiagram({ damage, className, fillPanel = false }: { damage: CarDamage; className?: string; fillPanel?: boolean }) {
  const glowId = useId();
  const zone = zoneStyle(glowId);
  const rows = damage.variant === "open-wheel" ? openWheelRows(damage) : closedWheelRows(damage);
  const chips: Chip[] = damage.variant === "open-wheel"
    ? [
      { key: "engine", label: m.label_engine(), reading: percent(damage.enginePct) },
      { key: "drs", label: m.analyse_drs(), reading: fault(damage.drsFault) },
      { key: "ers", label: m.f1live_ers_label(), reading: fault(damage.ersFault) },
    ]
    : damage.wheels
      ? WHEEL_KEYS.flatMap((key) => {
        const state = damage.wheels?.[key];
        if (state !== "flat" && state !== "detached") return [];
        return [{
          key: `wheel-${key}`,
          label: `${wheelLabel(key)} ${state === "flat" ? m.damage_wheel_flat() : m.damage_wheel_detached()}`,
          color: state === "detached" ? severityColor(3) : severityColor(2),
        }];
      })
      : [];
  const wheelSummary = damage.variant === "closed-wheel" && damage.wheels
    ? WHEEL_KEYS.flatMap((key) => {
      const label = wheelStateLabel(damage.wheels?.[key]);
      return label ? [`${wheelLabel(key)} ${label}`] : [];
    })
    : [];
  const chipSummary = damage.variant === "open-wheel"
    ? chips.flatMap(({ label, reading }) => reading ? [`${label} ${formatReading(reading)}`] : [])
    : [];
  const summary = [
    ...rows.map(({ label, readings }) => `${label} ${readings.map(formatReading).join(" / ")}`),
    ...wheelSummary,
    ...chipSummary,
  ].join(", ");

  return (
    <div className={cn("flex flex-col", className)}>
      <svg viewBox={fillPanel && damage.variant === "closed-wheel" ? CLOSED_WHEEL_CONTENT : "-30 0 420 290"} className="min-h-0 w-full flex-auto" role="img" aria-label={summary}>
        <defs>
          <filter id={glowId} x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="3.5" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {damage.variant === "open-wheel" ? <OpenWheelCar damage={damage} zone={zone} /> : <ClosedWheelCar damage={damage} zone={zone} glowId={glowId} />}

        {rows.map(({ key, label, readings, side, y, anchor }) => {
          const left = side === "left";
          const textX = left ? LEFT_TEXT_X : RIGHT_TEXT_X;
          const lineColor = readingColor(readings.find(({ value }) => value !== undefined && value > 0) ?? readings[0]);
          return (
            <g key={key}>
              {anchor && (
                <>
                  <path d={`M${textX + (left ? 6 : -6)} ${y} H${left ? 98 : 262} L${anchor[0]} ${anchor[1]}`} fill="none" stroke={lineColor} strokeOpacity="0.5" strokeWidth="0.9" />
                  <circle cx={anchor[0]} cy={anchor[1]} r="2.4" fill={lineColor} stroke="var(--app-bg)" strokeWidth="1" />
                </>
              )}
              <text x={textX} y={y - 5} textAnchor={left ? "end" : "start"} fill="var(--app-text-muted)" fontSize="10" letterSpacing="0.04em">{label}</text>
              <text x={textX} y={y + 12} textAnchor={left ? "end" : "start"} fontSize="15" fontWeight="var(--font-weight-bold)" fontFamily="var(--font-mono)">
                {readings.map((reading, index) => (
                  <tspan key={index} fill={readingColor(reading)}>{index > 0 && <tspan fill="var(--app-text-dim)"> · </tspan>}{formatReading(reading)}</tspan>
                ))}
              </text>
            </g>
          );
        })}
      </svg>
      {chips.length > 0 && (
        <div className="flex flex-none flex-wrap justify-center gap-2 px-2 pb-2">
          {chips.map(({ key, label, reading, color }) => (
            <span key={key} className="flex items-center gap-1.5 rounded-sm border border-app-border bg-app-surface-alt px-2 py-0.5 text-app-detail">
              {reading ? (
                <>
                  <span className="text-app-text-muted">{label}</span>
                  <span className="font-mono font-bold tabular-nums" style={{ color: color ?? readingColor(reading) }}>{formatReading(reading)}</span>
                </>
              ) : (
                <span className="font-mono font-bold" style={{ color }}>{label}</span>
              )}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
