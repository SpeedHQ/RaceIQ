import { useMemo } from "react";
import type { CornerTarget, GeneratedLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { CARD_CLASS } from "../../debrief/shared";
import { Lane, type LaneSeries } from "./Lane";
import { useMeasuredWidth } from "./use-measured-width";

/** The coached lap's recorded traces. */
interface CoachingTracePrimary {
  lapNumber: number;
  /** Distance fractions 0..1 along the lap, ascending. */
  frac: ArrayLike<number>;
  speedMps: ArrayLike<number>;
  /** Brake pedal 0..1 per sample. */
  brake: ArrayLike<number>;
}

interface CornerAxisProps {
  corners: readonly CornerTarget[];
  lapLength: number;
  selectedCorner: number;
  /** Corners of the selected habit. */
  marked: readonly number[];
  onSelectCorner: (corner: number) => void;
}

const GRID = 512;
const FLOOR_SPEED_MPS = 3;
const LANE_HEIGHT = 90;
const CORNER_LABEL_GAP_PX = 28;
const PRIMARY_COLOR = "var(--app-accent)";
const GENERATED_COLOR = "color-mix(in srgb, var(--app-text-muted) 70%, transparent)";

function interpAt(xs: ArrayLike<number>, ys: ArrayLike<number>, x: number): number {
  if (xs.length === 0) return Number.NaN;
  if (x <= xs[0]!) return ys[0]!;
  if (x >= xs[xs.length - 1]!) return ys[ys.length - 1]!;
  let low = 0;
  let high = xs.length - 1;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (xs[mid]! <= x) low = mid;
    else high = mid;
  }
  const span = xs[high]! - xs[low]!;
  const t = span > 0 ? (x - xs[low]!) / span : 0;
  return ys[low]! + t * (ys[high]! - ys[low]!);
}

/** Longitudinal acceleration from a speed curve over distance: a = v · dv/dd. */
function accelFromSpeed(frac: readonly number[], speed: readonly number[], spanMeters: number): number[] {
  const step = (frac[1]! - frac[0]!) * spanMeters;
  return frac.map((_, i) => {
    const vPrev = interpAt(frac, speed, frac[i]! - step / 2);
    const vNext = interpAt(frac, speed, frac[i]! + step / 2);
    const v = Math.max(FLOOR_SPEED_MPS, speed[i]!);
    return ((vNext - vPrev) / Math.max(1e-6, step)) * v;
  });
}

function resample(line: GeneratedLine, primary: CoachingTracePrimary) {
  const frac = Array.from({ length: GRID }, (_, i) => i / (GRID - 1));
  const generatedSpeed = frac.map((f) => interpAt(line.distance, line.speed, f * line.length));
  const generatedBrake = frac.map((f) => {
    const index = line.distance.findIndex((value) => value >= f * line.length);
    return line.phase[index] === "brake" ? 1 : 0;
  });
  const primarySpeed = frac.map((f) => interpAt(primary.frac, primary.speedMps, f));
  return {
    speed: laneSeries(frac, primarySpeed, generatedSpeed),
    brake: laneSeries(frac, frac.map((f) => interpAt(primary.frac, primary.brake, f)), generatedBrake),
    acceleration: laneSeries(frac, accelFromSpeed(frac, primarySpeed, line.length), accelFromSpeed(frac, generatedSpeed, line.length)),
    topSpeed: Math.max(10, ...primarySpeed, ...generatedSpeed),
  };
}

function laneSeries(frac: number[], primaryValues: number[], generatedValues: number[]): [LaneSeries, LaneSeries] {
  return [
    { x: frac, values: primaryValues, color: PRIMARY_COLOR, width: 2 },
    { x: frac, values: generatedValues, color: GENERATED_COLOR, width: 1.4, dash: [4, 3] },
  ];
}

function TooltipRow({ label, color, value }: { label: string; color: string; value: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="inline-block h-1 w-3 rounded-sm" style={{ background: color }} aria-hidden="true" />
      <span className="text-app-text-muted">{label}</span>
      <span className="ml-auto font-mono tabular-nums text-app-text">{value}</span>
    </div>
  );
}

const lapPercent = (distance: number, lapLength: number) => ((((distance % lapLength) + lapLength) % lapLength) / lapLength) * 100;

/** Corners with room for their label: the selected one first, then the rest of its habit, then the others. */
function cornersWithRoom({ corners, lapLength, selectedCorner, marked }: CornerAxisProps, width: number): Set<number> {
  const rank = (corner: number) => (corner === selectedCorner ? 0 : marked.includes(corner) ? 1 : 2);
  const shown = new Map<number, number>();
  for (const corner of [...corners.keys()].sort((a, b) => rank(a) - rank(b))) {
    const at = (lapPercent(corners[corner]!.apexAt, lapLength) / 100) * width;
    if ([...shown.values()].every((other) => Math.abs(other - at) >= CORNER_LABEL_GAP_PX)) shown.set(corner, at);
  }
  return new Set(shown.keys());
}

/** One chart with the corners above it. Only the first chart's corners are tab stops; the others repeat them. */
function TraceCard({ title, isFirst, axis, series, domain, format, primaryLabel, cursorFrac, onCursorFrac }: {
  title: string;
  isFirst: boolean;
  axis: CornerAxisProps;
  series: [LaneSeries, LaneSeries];
  domain: [number, number];
  format: (value: number) => string;
  primaryLabel: string;
  cursorFrac: number | null;
  onCursorFrac: (frac: number | null) => void;
}) {
  const { ref, width } = useMeasuredWidth<HTMLDivElement>(300);
  const { corners, lapLength, selectedCorner, marked, onSelectCorner } = axis;
  const shown = cornersWithRoom(axis, width);
  const valueAt = (values: ArrayLike<number>, frac: number) => values[Math.min(Math.round(frac * (GRID - 1)), GRID - 1)]!;
  return (
    <section aria-label={title} className={`${CARD_CLASS} px-3.5 pt-2.5 pb-2`}>
      <h3 className="text-app-detail font-semibold text-app-text">{title}</h3>
      <div ref={ref} className="relative overflow-x-clip">
        <div className="relative my-1 h-7">
          {corners.map(({ index, apexAt }, corner) => shown.has(corner) && (
            <button key={index} type="button" tabIndex={isFirst ? 0 : -1} aria-pressed={corner === selectedCorner} aria-label={m.racing_line_select_corner({ corner: `T${index}` })} onClick={() => onSelectCorner(corner)}
              style={{ left: `clamp(14px, ${lapPercent(apexAt, lapLength)}%, 100% - 14px)` }}
              className={`absolute inset-y-0 min-w-7 -translate-x-1/2 cursor-pointer rounded-[9px] px-1 text-app-label font-medium hover:bg-app-card-raised focus-visible:outline-2 focus-visible:outline-app-accent aria-pressed:bg-app-selected aria-pressed:text-app-text ${marked.includes(corner) ? "text-app-text" : "text-app-text-muted"}`}>
              T{index}
            </button>
          ))}
        </div>
        <div className="relative">
          {marked.map((corner) => {
            const target = corners[corner]!;
            return (
              <div key={corner} aria-hidden="true" data-testid="coaching-corner-band" className={`absolute inset-y-0 rounded-lg ${corner === selectedCorner ? "bg-app-text/10" : "bg-app-text/5"}`}
                style={{ left: `${lapPercent(target.brakeAt, lapLength)}%`, width: `${lapPercent(target.fullThrottleAt - target.brakeAt, lapLength)}%` }} />
            );
          })}
          <Lane height={LANE_HEIGHT} domain={domain} cursorFrac={cursorFrac} onCursorFrac={onCursorFrac} series={series}
            tooltip={(frac) => (
              <div className="space-y-0.5">
                <TooltipRow label={primaryLabel} color={PRIMARY_COLOR} value={format(valueAt(series[0].values, frac))} />
                <TooltipRow label={m.racing_line_map_suggested_line()} color={GENERATED_COLOR} value={format(valueAt(series[1].values, frac))} />
              </div>
            )}
          />
        </div>
      </div>
    </section>
  );
}

/** Speed, braking and acceleration of the coached lap against the suggested line. */
export function CoachingTraceChart({ line, primary, units, cursorFrac, onCursorFrac, ...axis }: Omit<CornerAxisProps, "lapLength"> & {
  line: GeneratedLine;
  primary: CoachingTracePrimary;
  units: ReturnType<typeof useUnits>;
  cursorFrac: number | null;
  onCursorFrac: (frac: number | null) => void;
}) {
  // Fractions are track fractions: the suggested line is sampled at the same
  // point of the lap, even when the recording's distance span is short.
  const data = useMemo(() => (line.length > 0 && primary.frac.length >= 8 ? resample(line, primary) : null), [line, primary]);
  if (!data) return null;
  const shared = { axis: { ...axis, lapLength: line.length }, primaryLabel: m.racing_line_trend_lap({ lap: primary.lapNumber }), cursorFrac, onCursorFrac };
  return (
    <div data-testid="coaching-trace-chart" className="grid shrink-0 grid-cols-1 gap-3.5 @4xl/workspace:grid-cols-3">
      <TraceCard {...shared} isFirst title={`${m.label_speed()} (${units.speedLabel})`} series={data.speed} domain={[0, data.topSpeed]} format={(speed) => `${Math.round(units.speed(speed))} ${units.speedLabel}`} />
      <TraceCard {...shared} isFirst={false} title={`${m.label_braking()} (%)`} series={data.brake} domain={[0, 1]} format={(brake) => `${Math.round(brake * 100)}%`} />
      <TraceCard {...shared} isFirst={false} title={`${m.label_acceleration()} (m/s²)`} series={data.acceleration} domain={[-6, 6]} format={(acceleration) => `${acceleration.toFixed(1)} m/s²`} />
    </div>
  );
}
