import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";

export const PLOT_L = 44;

type AlignedLap = AlignedLapSet["laps"][number];

/** Grid points shown: the whole lap, or one corner with some track on either side. */
export function chartRange(loss: LapLoss, corner: number | null, points: number, stepMeters: number): { from: number; to: number } {
  if (corner == null) return { from: 0, to: points - 1 };
  const pad = Math.round(40 / stepMeters);
  const { startIdx, endIdx } = loss.corners[corner];
  return { from: Math.max(0, startIdx - pad), to: Math.min(points - 1, endIdx + pad) };
}

export const chartX = (i: number, from: number, to: number, width: number) => PLOT_L + ((i - from) / (to - from)) * (width - PLOT_L - 6);

export function chartPlot({ lap, ref, loss, from, to, units, width }: {
  lap: AlignedLap;
  ref: AlignedLap;
  loss: LapLoss;
  from: number;
  to: number;
  units: { speed: (mps: number) => number };
  width: number;
}) {
  const xOf = (i: number) => chartX(i, from, to, width);
  const step = Math.max(1, Math.floor((to - from) / 700));
  const idx: number[] = [];
  for (let i = from; i <= to; i += step) idx.push(i);
  const speeds = idx.flatMap((i) => [units.speed(lap.speedMps[i]), units.speed(ref.speedMps[i])]);
  const lo = Math.floor(Math.min(...speeds) / 20) * 20;
  const hi = Math.ceil(Math.max(...speeds) / 20) * 20;
  const yS = (mps: number) => 14 + ((hi - units.speed(mps)) / (hi - lo)) * 116;
  const reach = Math.min(8, Math.max(2, Math.ceil(Math.max(...idx.map((i) => Math.abs(loss.offsetM[i]))))));
  const yO = (metres: number) => 208 + (metres / reach) * 32;
  const line = (y: (i: number) => number) => idx.map((i, k) => `${k ? "L" : "M"}${xOf(i).toFixed(1)} ${y(i).toFixed(1)}`).join("");
  const own = line((i) => yS(lap.speedMps[i]));
  const area = `${own}${[...idx].reverse().map((i) => `L${xOf(i).toFixed(1)} ${yS(ref.speedMps[i]).toFixed(1)}`).join("")}Z`;
  const offset = line((i) => yO(Math.max(-8, Math.min(8, loss.offsetM[i]))));
  return { own, area, reference: line((i) => yS(ref.speedMps[i])), offset, lo, hi, reach };
}
