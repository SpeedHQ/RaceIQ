import { useCallback, useMemo, useState } from "react";
import type { GeneratedLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { CoachingTraceLabels, CoachingTracePrimary } from "@raceiq/shared/racing/tracks/racing-line-overlay";
import { Lane, type LaneSeries } from "./Lane";

const GRID = 512;
const FLOOR_SPEED_MPS = 3;
const PRIMARY_COLOR = "var(--app-accent)";
const GENERATED_COLOR = "color-mix(in srgb, var(--app-text-muted) 70%, transparent)";
const DELTA_COLOR = "var(--status-warning)";
const ZERO_LINE_COLOR = "var(--app-text-dim)";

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

interface Resampled {
  frac: number[];
  generatedSpeed: number[];
  generatedBrake: number[];
  primarySpeed: number[];
  primaryBrake: number[];
  generatedAccel: number[];
  primaryAccel: number[];
  delta: number[];
  deltaTotal: number;
}

function cumulativeTime(frac: readonly number[], speed: readonly number[], spanMeters: number, totalSeconds?: number): number[] {
  const times = [0];
  for (let i = 1; i < frac.length; i++) {
    const ds = Math.max(0, frac[i]! - frac[i - 1]!) * spanMeters;
    const avgSpeed = Math.max(FLOOR_SPEED_MPS, (speed[i - 1]! + speed[i]!) / 2);
    times.push(times[i - 1]! + ds / avgSpeed);
  }
  const total = times[times.length - 1]!;
  if (totalSeconds !== undefined && total > 0) {
    const scale = totalSeconds / total;
    return times.map((value) => value * scale);
  }
  return times;
}

function resample(line: GeneratedLine, primary: CoachingTracePrimary, predictedLapTime: number): Resampled {
  const frac = Array.from({ length: GRID }, (_, i) => i / (GRID - 1));
  // 1 at points whose nearest generated-line sample is in the brake phase, else 0.
  const brakeFlags = line.phase.map((phase) => (phase === "brake" ? 1 : 0));
  const generatedSpeed = frac.map((f) => {
    return interpAt(line.distance, line.speed, f * line.length);
  });
  const generatedBrake = frac.map((f) => {
    const i = line.distance.findIndex((value) => value >= f * line.length);
    return i < 0 ? 0 : brakeFlags[Math.min(i, brakeFlags.length - 1)]!;
  });
  const primarySpeed = frac.map((f) => interpAt(primary.frac, primary.speedMps, f));
  const primaryBrake = frac.map((f) => interpAt(primary.frac, primary.brake, f));
  const lapTime = cumulativeTime(frac, primarySpeed, line.length, primary.lapTime);
  const lineTime = cumulativeTime(frac, generatedSpeed, line.length, predictedLapTime);
  const delta = frac.map((_, i) => lapTime[i]! - lineTime[i]!);
  return {
    frac,
    generatedSpeed,
    generatedBrake,
    primarySpeed,
    primaryBrake,
    generatedAccel: accelFromSpeed(frac, generatedSpeed, line.length),
    primaryAccel: accelFromSpeed(frac, primarySpeed, line.length),
    delta,
    deltaTotal: delta[delta.length - 1] ?? 0,
  };
}

function formatDelta(seconds: number): string {
  return `${seconds > 0 ? "+" : ""}${seconds.toFixed(2)} s`;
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

function laneSeries(frac: readonly number[], primaryValues: readonly number[], generatedValues: readonly number[]): LaneSeries[] {
  return [
    { x: frac, values: primaryValues, color: PRIMARY_COLOR, width: 2 },
    { x: frac, values: generatedValues, color: GENERATED_COLOR, width: 1.4, dash: [4, 3] },
  ];
}

function valueAt(frac: number, values: readonly number[]): number {
  const idx = Math.min(Math.round(frac * (GRID - 1)), GRID - 1);
  return values[idx]!;
}

/** Speed / brake / acceleration lanes comparing the generated suggested line against the primary lap's recording. */
export function CoachingTraceChart({
  line,
  predictedLapTime,
  primary, labels, cursorFrac, onCursorFrac }: {
  line: GeneratedLine;
  predictedLapTime: number;
  primary: CoachingTracePrimary | null;
  labels: CoachingTraceLabels;
  cursorFrac?: number | null;
  onCursorFrac?: (frac: number | null) => void;
}) {
  const [localCursorFrac, setLocalCursorFrac] = useState<number | null>(null);
  const activeCursorFrac = cursorFrac !== undefined ? cursorFrac : localCursorFrac;
  const setActiveCursorFrac = useCallback((frac: number | null) => {
    setLocalCursorFrac(frac);
    onCursorFrac?.(frac);
  }, [onCursorFrac]);
  const data = useMemo(() => {
    if (!primary || !(line.length > 0) || primary.frac.length < 8) return null;
    // Fractions are track fractions: sample the suggested line at the same
    // point of the lap, even when the recording's distance span is short.
    return resample(line, primary, predictedLapTime);
  }, [line, predictedLapTime, primary]);

  if (!data) {
    return (
      <div data-testid="coaching-trace-chart" className="rounded-md border border-app-border bg-app-surface p-3 text-app-compact text-app-text-dim">
        {labels.suggestedLine}
      </div>
    );
  }

  const readout = activeCursorFrac == null
    ? labels.hoverHint
    : `${Math.round(activeCursorFrac * line.length)} m · ${(activeCursorFrac * 100).toFixed(0)}% · Δ ${formatDelta(valueAt(activeCursorFrac, data.delta))}`;

  return (
    <div data-testid="coaching-trace-chart" className="rounded-md border border-app-border bg-app-surface p-3">
      <div className="mb-2 flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <div className="text-sm font-semibold">{labels.title}</div>
          <div data-testid="coaching-trace-readout" className="text-app-caption text-app-text-muted">{readout}</div>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-app-caption text-app-text-muted">
          <span data-testid="coaching-time-left" className="text-right">
            <span className="block text-app-caption text-app-text-muted">{labels.timeLeftOnTable}</span>
            <span
              className="block font-mono text-sm font-semibold tabular-nums"
              style={{ color: data.deltaTotal > 0 ? "var(--status-warning)" : data.deltaTotal < 0 ? "var(--status-success)" : "var(--app-text)" }}
            >
              {formatDelta(data.deltaTotal)}
            </span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 rounded-sm" style={{ background: PRIMARY_COLOR }} aria-hidden="true" />
            {labels.primaryLap}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block w-4 border-t-2 border-dashed" style={{ borderColor: GENERATED_COLOR }} aria-hidden="true" />
            {labels.suggestedLine}
          </span>
        </div>
      </div>
      <Lane
        title={labels.speed}
        height={96}
        domain={[0, Math.max(10, ...data.primarySpeed, ...data.generatedSpeed)]}
        cursorFrac={activeCursorFrac}
        onCursorFrac={setActiveCursorFrac}
        tooltip={(frac) => (
          <div className="space-y-0.5">
            <TooltipRow label={labels.primaryLap} color={PRIMARY_COLOR} value={labels.formatSpeed(valueAt(frac, data.primarySpeed))} />
            <TooltipRow label={labels.suggestedLine} color={GENERATED_COLOR} value={labels.formatSpeed(valueAt(frac, data.generatedSpeed))} />
          </div>
        )}
        series={laneSeries(data.frac, data.primarySpeed, data.generatedSpeed)}
      />
      <Lane
        title={labels.brake}
        height={64}
        domain={[0, 1]}
        cursorFrac={activeCursorFrac}
        onCursorFrac={setActiveCursorFrac}
        tooltip={(frac) => (
          <div className="space-y-0.5">
            <TooltipRow label={labels.primaryLap} color={PRIMARY_COLOR} value={`${Math.round(valueAt(frac, data.primaryBrake) * 100)}%`} />
            <TooltipRow label={labels.suggestedLine} color={GENERATED_COLOR} value={valueAt(frac, data.generatedBrake) > 0 ? labels.brake : "—"} />
          </div>
        )}
        series={laneSeries(data.frac, data.primaryBrake, data.generatedBrake)}
      />
      <Lane
        title={labels.acceleration}
        height={80}
        domain={[-6, 6]}
        cursorFrac={activeCursorFrac}
        onCursorFrac={setActiveCursorFrac}
        tooltip={(frac) => (
          <div className="space-y-0.5">
            <TooltipRow label={labels.primaryLap} color={PRIMARY_COLOR} value={labels.formatAccel(valueAt(frac, data.primaryAccel))} />
            <TooltipRow label={labels.suggestedLine} color={GENERATED_COLOR} value={labels.formatAccel(valueAt(frac, data.generatedAccel))} />
          </div>
        )}
        series={laneSeries(data.frac, data.primaryAccel, data.generatedAccel)}
      />
      <Lane
        title={labels.delta}
        height={56}
        domain={[
          Math.min(0, ...data.delta),
          Math.max(0, ...data.delta),
        ]}
        horizontalLines={[{ value: 0, color: ZERO_LINE_COLOR, opacity: 0.5 }]}
        cursorFrac={activeCursorFrac}
        onCursorFrac={setActiveCursorFrac}
        tooltip={(frac) => (
          <div className="space-y-0.5">
            <TooltipRow label={labels.delta} color={DELTA_COLOR} value={formatDelta(valueAt(frac, data.delta))} />
          </div>
        )}
        series={[{ x: data.frac, values: data.delta, color: DELTA_COLOR, width: 1.8 }]}
      />
      <div className="mt-1 flex justify-between px-1 font-mono text-app-caption tabular-nums text-app-text-dim" aria-hidden="true">
        <span>0 m</span>
        <span>{Math.round(line.length)} m</span>
      </div>
    </div>
  );
}
