import { useCallback, useMemo, type ReactNode } from "react";
import { controlInputPercent } from "@raceiq/scene-3d/vehicle-dynamics";
import { EMPTY_VALUE } from "@raceiq/shared/core/delta-format";
import { m } from "@raceiq/client-platform/messages";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { ReplaySession, SpectateController, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import { G } from "../spectate-analytics";
import { SUSPENSION_CHANNELS, type LiveWidget as LiveWidgetId } from "./catalog";
import { ChartArea, LAP_COLORS, LayeredCanvas, SINGLE_COLOR, WHEEL_LABELS, WIDGET_ROOT, tickFont, type Draw } from "./charts";
import { plotPoints, plotPointsAt, RAD_TO_DEG, readNumber, rpmOf, type Values } from "./segment-data";
import { Chassis } from "./ChassisWidget";

type Side = "a" | "b";
interface Props { pair: ReplaySession; controller: SpectateController; snapshot: SpectateSnapshot; title: string }

const fourWheels = (values: Values | undefined, id: string): readonly number[] | null => {
  const value = values?.[id];
  return Array.isArray(value) && value.length >= 4 && value.slice(0, 4).every((item) => typeof item === "number" && Number.isFinite(item)) ? value as number[] : null;
};
function sides(pair: ReplaySession, snapshot: SpectateSnapshot): { side: Side; values: Values | undefined; color: string }[] {
  return pair.b
    ? [{ side: "a", values: snapshot.a?.values, color: LAP_COLORS.a }, { side: "b", values: snapshot.b?.values, color: LAP_COLORS.b }]
    : [{ side: "a", values: snapshot.a?.values, color: SINGLE_COLOR }];
}

function LapLetter({ side, color }: { side: Side; color: string }) {
  return <span className="text-app-caption font-semibold" style={{ color }}>{side.toUpperCase()}</span>;
}

function Readout({ label, compare, values, stacked }: { label: string; compare: boolean; values: { side: Side; text: string | null; color: string }[]; stacked?: boolean }) {
  return <div className={`py-0.5 text-app-detail ${stacked ? "grid gap-0.5" : "flex items-baseline justify-between gap-2"}`} data-live-readout={label}>
    <span className="truncate text-app-text-muted">{label}</span>
    <span className={`flex shrink-0 gap-2 tabular-nums font-semibold ${stacked ? "text-app-body" : ""}`}>
      {values.map(({ side, text, color }) => <span key={side} className="inline-flex items-baseline gap-1">
        {compare && <LapLetter side={side} color={color} />}
        <span data-live-value={side} style={compare ? { color } : undefined}>{text ?? EMPTY_VALUE}</span>
      </span>)}
    </span>
  </div>;
}

/** 0..1 bar, or -1..1 from the centre when `centered`. */
function MeterBar({ value, color, centered }: { value: number | null; color: string; centered?: boolean }) {
  const clamped = value === null ? 0 : Math.max(centered ? -1 : 0, Math.min(1, value));
  const left = centered ? 50 + Math.min(0, clamped) * 50 : 0, width = centered ? Math.abs(clamped) * 50 : clamped * 100;
  return <div aria-hidden className="relative h-1 overflow-hidden rounded-full bg-app-progress-track">
    {centered && <span className="absolute inset-y-0 left-1/2 w-px bg-app-text-muted/60" />}
    <span className="absolute inset-y-0 rounded-full" style={{ left: `${left}%`, width: `${width}%`, background: color }} />
  </div>;
}

function MeterRow({ label, entries }: { label: string; entries: { side: Side; value: number | null; text: string | null; color: string; centered?: boolean }[] }) {
  const compare = entries.length > 1;
  return <div className="grid grid-cols-[5rem_1fr] items-center gap-2 py-1" data-live-meter={label}>
    <span className="truncate text-app-detail text-app-text-muted">{label}</span>
    <div className="grid gap-1">
      {entries.map((entry) => <div key={entry.side} className="grid grid-cols-[1fr_4.25rem] items-center gap-2">
        <MeterBar value={entry.value} color={entry.color} centered={entry.centered} />
        <span className="flex justify-end gap-1 text-app-detail tabular-nums">
          {compare && <LapLetter side={entry.side} color={entry.color} />}
          <span data-live-value={entry.side}>{entry.text ?? EMPTY_VALUE}</span>
        </span>
      </div>)}
    </div>
  </div>;
}

function lapReach(pair: ReplaySession, read: (values: Values) => number | null): number {
  let reach = 0;
  for (const lap of pair.b ? [pair.a, pair.b] : [pair.a]) for (const sample of lap.samples) {
    const value = read(sample.values);
    if (value !== null) reach = Math.max(reach, Math.abs(value));
  }
  return reach;
}

const TRAIL_SECONDS = 1, TRAIL_STEPS = 20;
type TrailPoint = Record<Side, { x: number; y: number } | null>;
function drawTrail(ctx: CanvasRenderingContext2D, trail: readonly TrailPoint[], side: Side, toX: (g: number) => number, toY: (g: number) => number) {
  ctx.lineWidth = 2;
  ctx.globalAlpha = 0.5;
  ctx.beginPath();
  let started = false;
  for (const point of trail) {
    const at = point[side];
    if (!at) { started = false; continue; }
    if (started) ctx.lineTo(toX(at.x), toY(at.y)); else ctx.moveTo(toX(at.x), toY(at.y));
    started = true;
  }
  ctx.stroke();
  ctx.globalAlpha = 1;
}
function GCircle({ pair, controller, snapshot, title }: Props) {
  const reach = useMemo(() => {
    let peak = 1;
    for (const lap of pair.b ? [pair.a, pair.b] : [pair.a]) {
      const points = plotPoints(lap.samples, "gg");
      for (let index = 0; index < points.length; index++) peak = Math.max(peak, Math.abs(points.x[index]!), Math.abs(points.y[index]!));
    }
    return Math.ceil(peak * 2) / 2;
  }, [pair]);
  const geometry = (width: number, height: number) => ({ cx: width / 2, cy: height / 2, radius: Math.min(width, height) / 2 - 10 });

  const base = useCallback<Draw>((ctx, width, height) => {
    const { cx, cy, radius } = geometry(width, height);
    ctx.strokeStyle = "var(--app-border)";
    ctx.fillStyle = "var(--app-text-muted)";
    ctx.font = tickFont(ctx.canvas);
    ctx.lineWidth = 1;
    // Half-g rings for an ordinary lap; a lap with a recording spike gets few enough rings to stay readable.
    const step = reach <= 3 ? 0.5 : Math.ceil(reach / 4);
    for (let ring = step; ring <= reach; ring += step) {
      const labelled = step > 0.5 || Number.isInteger(ring);
      ctx.globalAlpha = labelled ? 1 : 0.45;
      ctx.beginPath(); ctx.arc(cx, cy, radius * ring / reach, 0, Math.PI * 2); ctx.stroke();
      if (labelled) ctx.fillText(`${ring} g`, cx + 3, cy - radius * ring / reach + 10);
    }
    ctx.globalAlpha = 1;
    ctx.beginPath(); ctx.moveTo(cx - radius, cy); ctx.lineTo(cx + radius, cy); ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy + radius); ctx.stroke();
  }, [reach]);

  const time = snapshot.time;
  const trail = useMemo(() => {
    const out: TrailPoint[] = [];
    for (let step = TRAIL_STEPS; step >= 0; step--) {
      const at = time - step * TRAIL_SECONDS / TRAIL_STEPS;
      if (at < 0) continue;
      const { a, b } = controller.sample(at, false);
      out.push({ a: a ? plotPointsAt(a.values, "gg")[0] ?? null : null, b: b ? plotPointsAt(b.values, "gg")[0] ?? null : null });
    }
    return out;
  }, [controller, time]);
  const valuesA = snapshot.a?.values, valuesB = snapshot.b?.values;
  const overlay = useCallback<Draw>((ctx, width, height) => {
    const { cx, cy, radius } = geometry(width, height);
    const toX = (g: number) => cx + g / reach * radius, toY = (g: number) => cy - g / reach * radius;
    for (const [side, values] of [["a", valuesA], ["b", pair.b ? valuesB : undefined]] as const) {
      const color = pair.b ? LAP_COLORS[side] : SINGLE_COLOR;
      ctx.strokeStyle = color;
      drawTrail(ctx, trail, side, toX, toY);
      const now = values ? plotPointsAt(values, "gg")[0] : undefined;
      if (!now) continue;
      ctx.fillStyle = color;
      ctx.strokeStyle = "var(--app-text)";
      ctx.beginPath(); ctx.arc(toX(now.x), toY(now.y), 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
  }, [reach, trail, valuesA, valuesB, pair.b]);

  const read = (id: string) => sides(pair, snapshot).map(({ side, values, color }) => {
    const value = values ? readNumber(values, id) : null;
    return { side, color, text: value === null ? null : `${(value / G).toFixed(2)} g` };
  });
  return <div className="flex min-h-0 flex-1 flex-col gap-2 @[20rem]:flex-row @[20rem]:items-stretch @[20rem]:gap-3">
    <ChartArea minHeight={120}><LayeredCanvas base={base} overlay={overlay} label={title} /></ChartArea>
    <div className="grid shrink-0 grid-cols-2 content-center gap-3 @[20rem]:grid-cols-1">
      <Readout stacked label={m.iracing_live_lateral_g()} compare={!!pair.b} values={read("motion.acceleration-x")} />
      <Readout stacked label={m.iracing_live_longitudinal_g()} compare={!!pair.b} values={read("motion.acceleration-z")} />
    </div>
  </div>;
}

function Inputs({ pair, snapshot }: Props) {
  const steerReach = useMemo(() => Math.max(1e-6, lapReach(pair, (values) => readNumber(values, "inputs.steer"))), [pair]);
  // Games with an automatic clutch record a channel that never moves.
  const usesClutch = useMemo(() => lapReach(pair, (values) => readNumber(values, "inputs.clutch")) > 0, [pair]);
  const pedal = (id: string, single: string) => sides(pair, snapshot).map(({ side, values, color }) => {
    const raw = values ? readNumber(values, id) : null, percent = raw === null ? null : controlInputPercent(raw);
    return { side, color: pair.b ? color : single, value: percent === null ? null : percent / 100, text: percent === null ? null : `${Math.round(percent)}%` };
  });
  const rows = [
    { id: "inputs.accel", label: m.chart_throttle(), entries: pedal("inputs.accel", "var(--ch-throttle)") },
    { id: "inputs.brake", label: m.chart_brake(), entries: pedal("inputs.brake", "var(--ch-brake)") },
    { id: "inputs.clutch", label: m.streaming_clutch(), entries: pedal("inputs.clutch", "var(--app-text-muted)") },
    { id: "inputs.steer", label: m.analyse_chart_steering(), entries: sides(pair, snapshot).map(({ side, values, color }) => {
      const steer = values ? readNumber(values, "inputs.steer") : null;
      return { side, color: pair.b ? color : "var(--ch-steer)", centered: true, value: steer === null ? null : steer / steerReach, text: steer === null ? null : `${Math.round(steer / steerReach * 100)}%` };
    }) },
  ].filter((row) => row.entries.some((entry) => entry.value !== null) && (row.id !== "inputs.clutch" || usesClutch));
  return <div className="flex min-h-0 flex-1 flex-col justify-evenly">{rows.map((row) => <MeterRow key={row.id} label={row.label} entries={row.entries} />)}</div>;
}

function Engine({ pair, snapshot }: Props) {
  const units = useUnits(pair.gameId);
  const lapMaxRpm = useMemo(() => lapReach(pair, rpmOf), [pair]);
  const all = sides(pair, snapshot);
  return <div className="flex min-h-0 flex-1 flex-col justify-evenly">
    <div className="flex justify-around">
      {all.map(({ side, values, color }) => {
        const gear = values ? readNumber(values, "inputs.gear") : null;
        return <div key={side} className="flex flex-col items-center">
          {pair.b && <span className="text-app-caption font-semibold" style={{ color }}>{side.toUpperCase()}</span>}
          <span className="text-3xl font-semibold tabular-nums" data-live-gear={side}>{gear === null ? "—" : gear === 0 ? "N" : gear < 0 ? "R" : gear}</span>
          <span className="text-app-caption text-app-text-muted">{m.spectate_gear()}</span>
        </div>;
      })}
    </div>
    <MeterRow label={m.dataguide_rpm()} entries={all.map(({ side, values, color }) => {
      const rpm = values ? rpmOf(values) : null, limit = (values ? readNumber(values, "engine.engine-max-rpm") : null) || lapMaxRpm;
      return { side, color: pair.b ? color : "var(--telemetry-rpm)", value: rpm === null || !limit ? null : rpm / limit, text: rpm === null ? null : String(Math.round(rpm)) };
    })} />
    <Readout label={m.label_speed()} compare={!!pair.b} values={all.map(({ side, values, color }) => {
      const speed = values ? readNumber(values, "motion.speed") : null;
      return { side, color, text: speed === null ? null : `${Math.round(units.speed(speed))} ${units.speedLabel}` };
    })} />
  </div>;
}

interface WheelRow { id: string; label: string; display: (value: number) => number; digits: number; suffix: string }
const formatRow = (row: WheelRow, value: number) => `${row.display(value).toFixed(row.digits)}${row.suffix}`;
const formatRowDelta = (row: WheelRow, a: number, b: number) => {
  const diff = row.display(a) - row.display(b), text = Math.abs(diff).toFixed(row.digits);
  return `${Number(text) === 0 ? "" : diff < 0 ? "−" : "+"}${text}${row.suffix}`;
};
/** One cell per wheel; each row is a native four-wheel channel, never averaged across wheels. */
function WheelGrid({ pair, snapshot, rows }: { pair: ReplaySession; snapshot: SpectateSnapshot; rows: readonly WheelRow[] }) {
  const all = sides(pair, snapshot).map((entry) => ({ ...entry, rows: rows.map((row) => fourWheels(entry.values, row.id)) }));
  const shown = rows.filter((_, index) => all.some((entry) => entry.rows[index] !== null));
  return <div className="grid min-h-0 flex-1 grid-cols-2 grid-rows-2 gap-x-4">
    {WHEEL_LABELS.map((wheel, wheelIndex) => <div key={wheel} data-live-wheel={wheel} className="flex flex-col justify-center border-t border-app-border/60 py-1.5">
      <div className="flex items-baseline justify-between gap-2 text-app-label font-medium text-app-text-secondary">
        <span>{wheel}</span>
        {pair.b && <span className="hidden text-app-caption font-normal text-app-text-muted @[20rem]:inline">A − B</span>}
      </div>
      {shown.map((row) => {
        const rowIndex = rows.indexOf(row);
        const valueA = all[0]?.rows[rowIndex]?.[wheelIndex], valueB = pair.b ? all[1]?.rows[rowIndex]?.[wheelIndex] : undefined;
        return <div key={row.id} className="flex flex-wrap items-baseline justify-between gap-x-2 text-app-detail">
          <span className="shrink-0 text-app-text-muted">{row.label}</span>
          <span className="ml-auto flex gap-1.5 tabular-nums">
            {all.map((entry) => {
              const value = entry.rows[rowIndex]?.[wheelIndex];
              return <span key={entry.side} className="inline-flex gap-0.5">
                {pair.b && <LapLetter side={entry.side} color={entry.color} />}
                <span data-live-value={entry.side} style={pair.b ? { color: entry.color } : undefined}>{value === undefined ? EMPTY_VALUE : formatRow(row, value)}</span>
              </span>;
            })}
            {pair.b && <span className="hidden text-app-text-muted @[20rem]:inline" data-live-delta>{valueA === undefined || valueB === undefined ? EMPTY_VALUE : formatRowDelta(row, valueA, valueB)}</span>}
          </span>
        </div>;
      })}
    </div>)}
  </div>;
}

function Tires({ pair, snapshot }: Props) {
  const units = useUnits(pair.gameId);
  const temperature = (value: number) => units.temp(value);
  return <>
    <p className="shrink-0 pb-1 text-app-caption text-app-text-muted">{units.tempLabel}</p>
    <WheelGrid pair={pair} snapshot={snapshot} rows={[
      { id: "tire.temperature.surface.representative", label: m.label_surface(), display: temperature, digits: 0, suffix: "°" },
      { id: "tire.temperature.core", label: m.label_core(), display: temperature, digits: 0, suffix: "°" },
    ]} />
  </>;
}

function Suspension({ pair, snapshot }: Props) {
  return <>
    <WheelGrid pair={pair} snapshot={snapshot} rows={[
      { id: SUSPENSION_CHANNELS[0], label: m.dataguide_travel(), display: (value) => value * 1000, digits: 0, suffix: " mm" },
      { id: SUSPENSION_CHANNELS[1], label: m.spectate_live_travel_share(), display: (value) => value * 100, digits: 0, suffix: "%" },
    ]} />
  </>;
}

function WheelSlip({ pair, snapshot }: Props) {
  return <>
    <WheelGrid pair={pair} snapshot={snapshot} rows={[
      { id: "tires.tire-slip-ratio", label: m.chart_slip_ratio(), display: (value) => value, digits: 2, suffix: "" },
      { id: "tires.tire-slip-angle", label: m.chart_slip_angle(), display: (value) => value * RAD_TO_DEG, digits: 1, suffix: "°" },
    ]} />
  </>;
}

const LIVE_COMPONENTS: Record<LiveWidgetId, (props: Props) => ReactNode> = {
  chassis: Chassis, "g-circle": GCircle, inputs: Inputs, engine: Engine, tires: Tires, suspension: Suspension, "wheel-slip": WheelSlip,
};
/** Readings of the packet at the playback cursor, for lap A and lap B side by side. */
export function LiveWidget({ widget, ...props }: Props & { widget: LiveWidgetId }) {
  const Component = LIVE_COMPONENTS[widget];
  return <section data-dock-live-widget={widget} className={WIDGET_ROOT}><Component {...props} /></section>;
}
