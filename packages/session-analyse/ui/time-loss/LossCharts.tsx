import { useMemo } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { signed, useWidth } from "./loss-parts";

const PLOT_L = 44;

export function LossCharts({ set, lapId, refId, loss, corner, cursor, onCursor, gameId }: {
  set: AlignedLapSet;
  lapId: number;
  refId: number;
  loss: LapLoss;
  corner: number | null;
  cursor: number | null;
  onCursor: (index: number | null) => void;
  gameId: GameId;
}) {
  const units = useUnits(gameId);
  const [CHART_W, chartRef] = useWidth(700);
  const lap = set.laps.find((candidate) => candidate.lapId === lapId)!;
  const ref = set.laps.find((candidate) => candidate.lapId === refId)!;
  const n = lap.speedMps.length;
  const pad = Math.round(40 / set.stepMeters);
  const from = corner == null ? 0 : Math.max(0, loss.corners[corner].startIdx - pad);
  const to = corner == null ? n - 1 : Math.min(n - 1, loss.corners[corner].endIdx + pad);
  const xOf = (i: number) => PLOT_L + ((i - from) / (to - from)) * (CHART_W - PLOT_L - 6);

  const plot = useMemo(() => {
    const step = Math.max(1, Math.floor((to - from) / 700));
    const idx: number[] = [];
    for (let i = from; i <= to; i += step) idx.push(i);
    const speeds = idx.flatMap((i) => [units.speed(lap.speedMps[i]), units.speed(ref.speedMps[i])]);
    const lo = Math.floor(Math.min(...speeds) / 20) * 20;
    const hi = Math.ceil(Math.max(...speeds) / 20) * 20;
    const yS = (mps: number) => 14 + ((hi - units.speed(mps)) / (hi - lo)) * 116;
    const reach = Math.max(2, Math.ceil(Math.max(...idx.map((i) => Math.abs(loss.offsetM[i])))));
    const yO = (metres: number) => 208 + (metres / Math.min(reach, 8)) * 32;
    const line = (y: (i: number) => number) => idx.map((i, k) => `${k ? "L" : "M"}${xOf(i).toFixed(1)} ${y(i).toFixed(1)}`).join("");
    const own = line((i) => yS(lap.speedMps[i]));
    const area = `${own}${[...idx].reverse().map((i) => `L${xOf(i).toFixed(1)} ${yS(ref.speedMps[i]).toFixed(1)}`).join("")}Z`;
    const offset = line((i) => yO(Math.max(-8, Math.min(8, loss.offsetM[i]))));
    return { own, area, reference: line((i) => yS(ref.speedMps[i])), offset, lo, hi, yS, reach: Math.min(reach, 8) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lap, ref, loss, from, to, units, CHART_W]);

  const cx = cursor != null && cursor >= from && cursor <= to ? xOf(cursor) : null;
  const end = cx != null && cx > CHART_W / 2;
  const label = { fontSize: 12, fill: "var(--app-text)", paintOrder: "stroke", stroke: "var(--app-bg)", strokeWidth: 5, textAnchor: end ? ("end" as const) : ("start" as const) };
  const dim = { fontSize: 12, fill: "var(--app-text-dim)" };
  return (
    <div className="min-w-0 rounded border border-app-border p-3">
      <svg
        role="img"
        aria-label={m.time_loss_charts_label()}
        ref={chartRef}
        data-testid="time-loss-charts"
        viewBox={`0 0 ${CHART_W} 262`}
        className="block h-[262px] w-full font-mono"
        onPointerLeave={() => onCursor(null)}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const x = ((event.clientX - box.left) / box.width) * CHART_W;
          const i = Math.round(from + ((x - PLOT_L) / (CHART_W - PLOT_L - 6)) * (to - from));
          onCursor(i >= from && i <= to ? i : null);
        }}
      >
        <clipPath id="tl-slow"><path d={`${plot.own}L${xOf(to)} 0L${PLOT_L} 0Z`} /></clipPath>
        <clipPath id="tl-fast"><path d={`${plot.own}L${xOf(to)} 140L${PLOT_L} 140Z`} /></clipPath>
        <text x={PLOT_L - 6} y={18} textAnchor="end" {...dim}>{plot.hi}</text>
        <text x={PLOT_L - 6} y={134} textAnchor="end" {...dim}>{plot.lo}</text>
        <path d={plot.area} fill="var(--status-danger)" opacity={0.55} clipPath="url(#tl-slow)" />
        <path d={plot.area} fill="var(--status-success)" opacity={0.45} clipPath="url(#tl-fast)" />
        <path d={plot.reference} fill="none" stroke="var(--app-text-muted)" strokeDasharray="4 3" />
        <path d={plot.own} fill="none" stroke="var(--app-text)" strokeWidth={1.8} />
        <text x={PLOT_L} y={160} {...dim}>{m.time_loss_offset_title()}</text>
        <text x={PLOT_L - 6} y={180} textAnchor="end" {...dim}>{m.time_loss_axis_left({ metres: plot.reach })}</text>
        <text x={PLOT_L - 6} y={244} textAnchor="end" {...dim}>{m.time_loss_axis_right({ metres: plot.reach })}</text>
        <path d={`${plot.offset}L${xOf(to)} 208L${PLOT_L} 208Z`} fill="var(--app-surface-hover)" />
        <line x1={PLOT_L} x2={CHART_W - 6} y1={208} y2={208} stroke="var(--app-text-dim)" strokeDasharray="4 3" />
        <path d={plot.offset} fill="none" stroke="var(--app-text-secondary)" strokeWidth={1.5} />
        {loss.corners.filter((candidate) => candidate.apexIdx >= from && candidate.apexIdx <= to).filter((candidate, i, shown) => i === 0 || xOf(candidate.apexIdx) - xOf(shown[i - 1].apexIdx) > 16).map((candidate) => (
          <text key={candidate.index} x={xOf(candidate.apexIdx)} y={259} textAnchor="middle" {...dim}>{candidate.label.replace(/^T/, "")}</text>
        ))}
        {cx != null && cursor != null && (
          <g data-testid="chart-cursor">
            <line x1={cx} x2={cx} y1={4} y2={246} stroke="var(--app-text-muted)" />
            <text x={cx + (end ? -8 : 8)} y={14} {...label}>{`${Math.round(units.speed(lap.speedMps[cursor]))} / ${Math.round(units.speed(ref.speedMps[cursor]))} ${units.speedLabel}  ${signed(loss.deltaS[cursor])} s`}</text>
            <text x={cx + (end ? -8 : 8)} y={174} {...label}>{(loss.offsetM[cursor] > 0 ? m.time_loss_offset_right : m.time_loss_offset_left)({ metres: Math.abs(loss.offsetM[cursor]).toFixed(1) })}</text>
          </g>
        )}
      </svg>
    </div>
  );
}
