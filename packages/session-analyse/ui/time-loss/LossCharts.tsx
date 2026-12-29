import { type PointerEvent, type MouseEvent, useMemo } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { cornerIndexAt, type CornerLoss, type LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { cn } from "@raceiq/frontend-pure/class-names";
import { chartPlot, chartRange, chartX, PLOT_L } from "./loss-chart-plot";
import { signed, useBoxSize } from "./loss-parts";

type AlignedLap = AlignedLapSet["laps"][number];

const DIM = { fontSize: 12, fill: "var(--app-text-dim)" };

function CornerTicks({ corners, xOf }: { corners: readonly CornerLoss[]; xOf: (i: number) => number }) {
  return corners.filter((candidate, i, shown) => i === 0 || xOf(candidate.apexIdx) - xOf(shown[i - 1].apexIdx) > 16).map((candidate) => (
    <text key={candidate.index} x={xOf(candidate.apexIdx)} y={259} textAnchor="middle" {...DIM}>{candidate.label.replace(/^T/, "")}</text>
  ));
}

function ChartCursor({ index, x, chartWidth, lap, reference, loss, units }: {
  index: number;
  x: number;
  chartWidth: number;
  lap: AlignedLap;
  reference: AlignedLap;
  loss: LapLoss;
  units: ReturnType<typeof useUnits>;
}) {
  const end = x > chartWidth / 2;
  const labelX = x + (end ? -8 : 8);
  const label = { fontSize: 12, fill: "var(--app-text)", paintOrder: "stroke", stroke: "var(--app-bg)", strokeWidth: 5, textAnchor: end ? ("end" as const) : ("start" as const) };
  return (
    <g data-testid="chart-cursor">
      <line x1={x} x2={x} y1={4} y2={246} stroke="var(--app-text-muted)" />
      <text x={labelX} y={14} {...label}>{`${Math.round(units.speed(lap.speedMps[index]))} / ${Math.round(units.speed(reference.speedMps[index]))} ${units.speedLabel}  ${signed(loss.deltaS[index])} s`}</text>
      <text x={labelX} y={174} {...label}>{(loss.offsetM[index] > 0 ? m.time_loss_offset_right : m.time_loss_offset_left)({ metres: Math.abs(loss.offsetM[index]).toFixed(1) })}</text>
    </g>
  );
}

export function LossCharts({ set, lapId, refId, loss, corner, cursor, onCursor, onCorner, gameId, className = "rounded border border-app-border p-3" }: {
  set: AlignedLapSet;
  lapId: number;
  refId: number;
  loss: LapLoss;
  corner: number | null;
  cursor: number | null;
  onCursor: (index: number | null) => void;
  /** Called with the corner of a clicked point. */
  onCorner?: (corner: number) => void;
  gameId: GameId;
  /** Frame around the charts. */
  className?: string;
}) {
  const units = useUnits(gameId);
  const [{ width: CHART_W }, chartRef] = useBoxSize({ width: 700, height: 262 });
  const lap = set.laps.find((candidate) => candidate.lapId === lapId)!;
  const ref = set.laps.find((candidate) => candidate.lapId === refId)!;
  const { from, to } = chartRange(loss, corner, lap.speedMps.length, set.stepMeters);
  const xOf = (i: number) => chartX(i, from, to, CHART_W);
  const plot = useMemo(() => chartPlot({ lap, ref, loss, from, to, units, width: CHART_W }), [lap, ref, loss, from, to, units, CHART_W]);
  const inRange = (i: number) => i >= from && i <= to;
  const pointAt = (event: PointerEvent<SVGSVGElement> | MouseEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = ((event.clientX - box.left) / box.width) * CHART_W;
    const i = Math.round(from + ((x - PLOT_L) / (CHART_W - PLOT_L - 6)) * (to - from));
    return inRange(i) ? i : null;
  };
  return (
    <div className={cn("min-w-0", className)}>
      <svg
        role="img"
        aria-label={m.time_loss_charts_label()}
        ref={chartRef}
        data-testid="time-loss-charts"
        viewBox={`0 0 ${CHART_W} 262`}
        className={cn("block h-[262px] w-full font-mono", onCorner && "cursor-pointer")}
        onPointerLeave={() => onCursor(null)}
        onPointerMove={(event) => onCursor(pointAt(event))}
        onClick={onCorner && ((event) => {
          const point = pointAt(event);
          const clicked = point == null ? null : cornerIndexAt(loss, point);
          if (clicked != null) onCorner(clicked);
        })}
      >
        <clipPath id="tl-slow"><path d={`${plot.own}L${xOf(to)} 0L${PLOT_L} 0Z`} /></clipPath>
        <clipPath id="tl-fast"><path d={`${plot.own}L${xOf(to)} 140L${PLOT_L} 140Z`} /></clipPath>
        <text x={PLOT_L - 6} y={18} textAnchor="end" {...DIM}>{plot.hi}</text>
        <text x={PLOT_L - 6} y={134} textAnchor="end" {...DIM}>{plot.lo}</text>
        <path d={plot.area} fill="var(--status-danger)" opacity={0.55} clipPath="url(#tl-slow)" />
        <path d={plot.area} fill="var(--status-success)" opacity={0.45} clipPath="url(#tl-fast)" />
        <path d={plot.reference} fill="none" stroke="var(--app-text-muted)" strokeDasharray="4 3" />
        <path d={plot.own} fill="none" stroke="var(--app-text)" strokeWidth={1.8} />
        <text x={PLOT_L} y={160} {...DIM}>{m.time_loss_offset_title()}</text>
        <text x={PLOT_L - 6} y={180} textAnchor="end" {...DIM}>{m.time_loss_axis_left({ metres: plot.reach })}</text>
        <text x={PLOT_L - 6} y={244} textAnchor="end" {...DIM}>{m.time_loss_axis_right({ metres: plot.reach })}</text>
        <path d={`${plot.offset}L${xOf(to)} 208L${PLOT_L} 208Z`} fill="var(--app-surface-hover)" />
        <line x1={PLOT_L} x2={CHART_W - 6} y1={208} y2={208} stroke="var(--app-text-dim)" strokeDasharray="4 3" />
        <path d={plot.offset} fill="none" stroke="var(--app-text-secondary)" strokeWidth={1.5} />
        <CornerTicks corners={loss.corners.filter((candidate) => inRange(candidate.apexIdx))} xOf={xOf} />
        {cursor != null && inRange(cursor) && <ChartCursor index={cursor} x={xOf(cursor)} chartWidth={CHART_W} lap={lap} reference={ref} loss={loss} units={units} />}
      </svg>
    </div>
  );
}
