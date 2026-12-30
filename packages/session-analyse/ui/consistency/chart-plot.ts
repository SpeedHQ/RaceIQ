import { chartX } from "../time-loss/loss-chart-plot";

export const CHART_H = 262;
export const PLOT_TOP = 16;
const AXIS_H = 28;
const MAX_POINTS = 700;
const LABEL_H = 14;

/** Grid points worth drawing at this width, always with the last one. */
export function drawnPoints(length: number, width: number): number[] {
  const step = Math.max(1, Math.floor(length / Math.min(MAX_POINTS, width)));
  const points: number[] = [];
  for (let i = 0; i < length - 1; i += step) points.push(i);
  points.push(length - 1);
  return points;
}

/** Where the plot ends, above the corner numbers. */
export function plotBottom(height: number): number {
  return height - AXIS_H;
}

interface Scale { low: number; high: number; y: (value: number) => number }

function scale(low: number, high: number, height: number): Scale {
  const bottom = plotBottom(height);
  return { low, high, y: (value) => PLOT_TOP + ((high - value) / (high - low)) * (bottom - PLOT_TOP) };
}

function extent(points: readonly number[], lines: readonly ArrayLike<number>[]): [number, number] {
  let low = Infinity, high = -Infinity;
  for (const line of lines) for (const i of points) {
    low = Math.min(low, line[i]!);
    high = Math.max(high, line[i]!);
  }
  return [low, high];
}

export function gapScale(points: readonly number[], lines: readonly ArrayLike<number>[], height: number): Scale {
  const [low, high] = extent(points, lines);
  return scale(Math.min(-0.1, low), Math.max(0.2, high), height);
}

export function speedScale(points: readonly number[], lines: readonly ArrayLike<number>[], toUnit: (mps: number) => number, height: number): Scale {
  const [low, high] = extent(points, lines);
  return scale(Math.floor(toUnit(low) / 20) * 20, Math.ceil(toUnit(high) / 20) * 20, height);
}

export function plotLine(points: readonly number[], length: number, width: number, y: (i: number) => number): string {
  return points.map((i, k) => `${k ? "L" : "M"}${chartX(i, 0, length - 1, width).toFixed(1)} ${y(i).toFixed(1)}`).join("");
}

/** Heights for the names at the line ends; null where a name would cover another. */
export function endLabels(lineEnds: readonly number[]): (number | null)[] {
  const spots: (number | null)[] = lineEnds.map(() => null);
  let last = -Infinity;
  const wanted = lineEnds.map((end, index) => ({ index, y: end < PLOT_TOP + 24 ? end + 15 : end - 6 })).sort((a, b) => a.y - b.y);
  for (const { index, y } of wanted) {
    if (y - last < LABEL_H) continue;
    spots[index] = last = y;
  }
  return spots;
}
